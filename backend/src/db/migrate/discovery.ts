import { Database } from 'bun:sqlite';
import crypto from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { DrizzleJournal, JournalEntry } from './journal.ts';

import { logger } from '../../utils/logger.ts';

/**
 * Hash a migration tag for the __drizzle_migrations.hash column.
 * Matches the CLI runner (scripts/lib/migrate/journal.ts computeHash).
 */
function computeTagHash(tag: string): string {
	return crypto.createHash('sha256').update(tag).digest('hex');
}

/**
 * Hash migration SQL content for tamper detection.
 * Matches the CLI runner (scripts/lib/migrate/journal.ts computeContentHash).
 */
function computeContentHash(sql: string): string {
	return crypto.createHash('sha256').update(sql).digest('hex');
}

/**
 * The .sql files in the migrations folder, or null when the folder does not exist. Any other
 * failure to list it (a permission error, a file where the folder should be) throws, so startup
 * never mistakes an unreadable folder for "no migrations".
 *
 * @param migrationsDir - The managed migrations folder
 * @returns The .sql file names, or null when the folder is absent
 * @throws Error naming the folder when it exists but cannot be listed
 */
function listMigrationSqlFiles(migrationsDir: string): null | string[] {
	try {
		return readdirSync(migrationsDir).filter((f) => f.endsWith('.sql'));
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
		throw new Error(
			`Cannot list the migrations folder ${migrationsDir}: ${err instanceof Error ? err.message : String(err)}`,
			{ cause: err },
		);
	}
}

function assertNoMigrationDrift(migrationsDir: string, journal: DrizzleJournal): void {
	const files = listMigrationSqlFiles(migrationsDir);
	if (files === null) return;
	const journaledTags = new Set(journal.entries.map((e) => e.tag));
	const sqlFiles = files.map((f) => f.replace(/\.sql$/, ''));
	const orphaned = sqlFiles.filter((tag) => !journaledTags.has(tag));
	if (orphaned.length === 0) return;
	logger.error(
		{ orphaned },
		`Migration drift detected: ${orphaned.length} .sql file(s) exist on disk ` +
			`but are not registered in _journal.json. Either delete the orphaned ` +
			`files or add them to _journal.json. Runner refuses to proceed.`,
	);
	throw new Error(
		`Migration drift: orphaned .sql file(s) not in journal: ${orphaned.join(', ')}`,
	);
}

/**
 * Open the migration connection. It changes no schema: the ledger is created or extended only by
 * ensureMigrationLedger, after the pre-migration backup, so a refused startup leaves the database
 * exactly as it found it.
 *
 * @param dbPath - The database file
 * @returns The open connection
 */
function openMigrationDatabase(dbPath: string): Database {
	const db = new Database(dbPath);
	db.exec('PRAGMA journal_mode = WAL');
	db.exec('PRAGMA foreign_keys = ON');
	return db;
}

/**
 * Create the __drizzle_migrations ledger if it is missing and add its content_hash column if it
 * predates it. Called only after the pre-migration backup succeeded, right before applying.
 *
 * @param db - The migration connection
 */
function ensureMigrationLedger(db: Database): void {
	db.exec(`
		CREATE TABLE IF NOT EXISTS "__drizzle_migrations" (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			hash TEXT NOT NULL,
			created_at INTEGER
		)
	`);
	// Nullable side column for content-hash tamper detection. Compatible with the
	// CLI runner and drizzle-kit, which only read/write (hash, created_at).
	const columns = db.query<{ name: string }, []>('PRAGMA table_info(__drizzle_migrations)').all();
	if (!columns.some((c) => c.name === 'content_hash')) {
		db.exec('ALTER TABLE __drizzle_migrations ADD COLUMN content_hash TEXT');
	}
}

/**
 * The applied ledger rows, read without changing anything: none when the ledger does not exist
 * yet, and a null content_hash for every row when the ledger predates that column.
 *
 * @param db - The migration connection
 * @returns Each applied row's tag hash and recorded content hash
 */
function readAppliedMigrations(db: Database): { content_hash: null | string; hash: string }[] {
	const columns = db
		.query<{ name: string }, []>('PRAGMA table_info(__drizzle_migrations)')
		.all()
		.map((c) => c.name);
	if (columns.length === 0) return [];
	const contentHash = columns.includes('content_hash') ? 'content_hash' : 'NULL AS content_hash';
	return db
		.query<{ content_hash: null | string; hash: string }, []>(
			`SELECT hash, ${contentHash} FROM __drizzle_migrations`,
		)
		.all();
}

/**
 * Warn (prominently) when a previously applied migration file's content no
 * longer matches the content hash recorded at apply time. Never auto-reruns.
 */
function warnOnContentHashMismatch(
	entry: JournalEntry,
	recordedContentHash: string,
	migrationsDir: string,
): void {
	const sqlPath = join(migrationsDir, `${entry.tag}.sql`);
	if (!existsSync(sqlPath)) return;
	const currentContentHash = computeContentHash(readFileSync(sqlPath, 'utf8'));
	if (currentContentHash === recordedContentHash) return;
	logger.warn(
		{ currentContentHash, recordedContentHash, tag: entry.tag },
		`MIGRATION CONTENT MISMATCH: ${entry.tag}.sql differs from the content recorded when it was applied. ` +
			`The migration will NOT be re-run. Verify the schema matches expectations.`,
	);
}

function selectPendingMigrations(
	db: Database,
	entries: JournalEntry[],
	migrationsDir: string,
): JournalEntry[] {
	const applied = readAppliedMigrations(db);
	const entryByTagHash = new Map(entries.map((e) => [computeTagHash(e.tag), e]));

	const appliedTagHashes = new Set<string>();
	const unknownHashes: string[] = [];
	for (const record of applied) {
		const entry = entryByTagHash.get(record.hash);
		if (!entry) {
			unknownHashes.push(record.hash);
			continue;
		}
		appliedTagHashes.add(record.hash);
		if (record.content_hash) {
			warnOnContentHashMismatch(entry, record.content_hash, migrationsDir);
		}
	}

	if (unknownHashes.length > 0) {
		throw new Error(
			`__drizzle_migrations contains ${unknownHashes.length} record(s) whose hash matches no ` +
				`journal tag. They were likely written by another tool (e.g. drizzle-kit migrate, ` +
				`which hashes file contents) or the journal was modified. Refusing to proceed - ` +
				`reconcile the migration journal manually instead of treating the database as unmigrated.`,
		);
	}

	return entries.filter((entry) => !appliedTagHashes.has(computeTagHash(entry.tag)));
}

export {
	assertNoMigrationDrift,
	computeContentHash,
	computeTagHash,
	ensureMigrationLedger,
	listMigrationSqlFiles,
	openMigrationDatabase,
	selectPendingMigrations,
};
