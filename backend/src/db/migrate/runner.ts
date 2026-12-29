import { type Database } from 'bun:sqlite';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

import { logger } from '../../utils/logger.ts';
import { PRE_MIGRATE_BACKUP_SUFFIX, removePreMigrationBackup } from './backup.ts';
import {
	assertNoMigrationDrift,
	ensureMigrationLedger,
	openMigrationDatabase,
	selectPendingMigrations,
} from './discovery.ts';
import {
	applyMigrationEntry,
	assertPostMigrationIntegrity,
	assertPreMigrationIntegrity,
	requirePreMigrationBackup,
} from './execution.ts';
import { assertJournalCoversMigrations, type JournalEntry, readJournal } from './journal.ts';
import { acquireMigrationLock } from './lock.ts';
import { validateDatabaseIntegrity } from './validate.ts';

/**
 * Auto-run pending Drizzle migrations on startup (SQLite only).
 *
 * Opens its own SQLite connection to apply migrations, then closes it. Call it before
 * initializeDatabase: on Windows an open application connection keeps the file from being restored.
 *
 * This handles:
 * - Fresh installs: database file exists but has no tables
 * - Upgrades: database has some migrations applied, new ones are pending
 * - No-op: all migrations already applied
 *
 * Safety features:
 * - A missing or empty journal while .sql files exist refuses startup before the database opens
 * - Pre-migration backup beside the database; if it cannot be written, no migration runs and the
 *   previous backup is kept
 * - Integrity check before the first migration, inside each migration's transaction and at the end
 * - Automatic restore from backup if the check at the end fails
 * - A backup left by a run that did not finish makes the next start check the database first
 *
 * PostgreSQL note: This module only supports SQLite. PostgreSQL deployments must
 * run migrations manually via `drizzle-kit push` or `drizzle-kit migrate` before
 * starting the application. See DEPLOYMENT.md for PostgreSQL migration procedure.
 */
function runAutoMigrations(dbPath: string, migrationsDir: string): void {
	const journalPath = join(migrationsDir, 'meta', '_journal.json');
	const journal = readJournal(journalPath);
	// A missing or empty journal with .sql files beside it is drift, never "nothing to do": the
	// runner refuses before it opens the database.
	assertJournalCoversMigrations(journalPath, journal, migrationsDir);
	if (!journal || journal.entries.length === 0) {
		return;
	}

	assertNoMigrationDrift(migrationsDir, journal);

	// One startup migrates this database at a time, from pending selection until validation, any
	// restore and backup cleanup finish, so overlapping startups never share the backup.
	const lock = acquireMigrationLock(dbPath);
	try {
		applyPendingMigrations(dbPath, migrationsDir, journal.entries);
	} finally {
		lock.release();
	}
}

/**
 * With nothing to migrate, a backup still beside the database means that an earlier run failed or
 * could not remove it. Check the database before the application runs on it.
 *
 * @param db - The migration connection
 * @param dbPath - The database file
 * @throws Error naming the backup when the database fails its checks
 */
function assertUsableBesideLeftoverBackup(db: Database, dbPath: string): void {
	const backupPath = dbPath + PRE_MIGRATE_BACKUP_SUFFIX;
	if (!existsSync(backupPath)) return;
	const errors = validateDatabaseIntegrity(db);
	if (errors.length > 0) {
		throw new Error(
			`The database fails its checks, and a backup from before an earlier migration is still ` +
				`there: ${backupPath}. Startup refused. Stop the application, keep a copy of the ` +
				`database, delete its -wal and -shm files, and put the backup in its place. ` +
				`Errors: ${errors.join('; ')}`,
		);
	}
	removePreMigrationBackup(backupPath);
}

/**
 * Select and apply the pending migrations under the startup-migration lock: integrity check,
 * backup, ledger, apply, post-check (restoring from the backup on failure), then backup cleanup.
 *
 * @param dbPath - The database file
 * @param migrationsDir - The managed migrations folder
 * @param entries - The journal's entries
 */
function applyPendingMigrations(
	dbPath: string,
	migrationsDir: string,
	entries: JournalEntry[],
): void {
	const db = openMigrationDatabase(dbPath);
	try {
		const pending = selectPendingMigrations(db, entries, migrationsDir);
		if (pending.length === 0) {
			assertUsableBesideLeftoverBackup(db, dbPath);
			return;
		}

		logger.info(`Applying ${pending.length} pending migration(s) on startup...`);

		assertPreMigrationIntegrity(db);
		const backupPath = requirePreMigrationBackup(db, dbPath);
		// The first schema change, the ledger, comes only after the backup exists.
		ensureMigrationLedger(db);

		for (const entry of pending) {
			applyMigrationEntry(db, entry, migrationsDir);
		}

		assertPostMigrationIntegrity(db, dbPath, backupPath);

		logger.info(
			`All ${pending.length} migration(s) applied successfully (schema version: ${pending[pending.length - 1]?.tag ?? 'unknown'})`,
		);

		removePreMigrationBackup(backupPath);
	} finally {
		try {
			// close(true) releases the file at once, which a restore needs before it can rename it.
			db.close(true);
		} catch {
			// Already closed during restore
		}
	}
}

export { runAutoMigrations };
