#!/usr/bin/env bun
/**
 * Gate: the CLI and startup migration runners carry the same safety guarantees
 * (`.aidd/features/migration-runner-safety`).
 *
 * CLI runner (scripts/lib/migrate), run from a copy in a temp root so its migration history file
 * lands there and not in this checkout's data/:
 *  1. A clean migration applies and its journal row records the SQL's content hash.
 *  2. A journal created with only (hash, created_at) gains content_hash additively; the legacy row
 *     keeps null and the next migration's row gets its hash.
 *  3. An applied row whose hash matches no journal tag refuses the run, and nothing is applied.
 *  4. A .sql file the journal does not list refuses the run.
 *  5. A migration that leaves a foreign-key violation fails before COMMIT: no journal row, no
 *     data. A control proves the fixture really produces a violation foreign_key_check reports.
 *  6. --baseline records content hashes too.
 * 11. A migrating run keeps the newest five timestamped pre-migration backups (both namings) and
 *     leaves the startup runner's fixed-name backup and unrelated files alone.
 * 12. Retention keeps the backup the run just took even when its timestamp is the oldest, and a
 *     directory it cannot list makes it warn and delete nothing rather than throw.
 * 21-22. A history file that cannot be written only warns: a valid batch still applies in full, and
 *     a failing migration still rolls back with its own error (lib/migration-history-cases.ts).
 * Startup runner (backend/src/db/migrate/execution.ts assertPostMigrationIntegrity):
 *  7. A failed post-check with no backup refuses startup instead of returning.
 *  8. A failed restore says the restore failed, never that the database was restored.
 *  9. A successful restore says so, and the restored file is the clean backup.
 * 10. A clean database passes.
 * 13-18. The real runAutoMigrations refuses to migrate without a pre-migration backup and changes
 *     no schema first (an older ledger included), keeps the previous backup until a new one is
 *     complete under a run-owned pending name, and refuses a missing or empty journal while .sql
 *     files exist and a migrations folder it cannot list (lib/migration-startup-cases.ts).
 * 19-20b. A startup-migration lock refuses the start, is never taken over, and is described with
 *     only what is known about it (lib/migration-lock-cases.ts).
 * 24-28. A migration that damages the database is undone and refused on every start, and a CLI
 *     rollback keeps the rows of related tables (lib/migration-damage-cases.ts).
 * 29. Both runners keep a rebuilt table's highest issued id (lib/migration-sequence-cases.ts).
 * 30. A note before PRAGMA foreign_keys=OFF costs no rows (lib/migration-note-cases.ts).
 */
import { Database } from 'bun:sqlite';
import { join } from 'node:path';

import { assertPostMigrationIntegrity } from '../backend/src/db/migrate/execution.ts';
import { damageCases } from './lib/migration-damage-cases.ts';
import { historyCases } from './lib/migration-history-cases.ts';
import { startupLockCases } from './lib/migration-lock-cases.ts';
import { noteCases } from './lib/migration-note-cases.ts';
import { retentionCase, retentionGuardsCase } from './lib/migration-retention-cases.ts';
import {
	ADD_SQL,
	type ApplyModule,
	BASE_SQL,
	BREAK_SQL,
	count,
	errorMessage,
	journalRows,
	LEGACY_JOURNAL_SQL,
	loadCliCopy,
	removeTempRoots,
	sha256,
	tempRoot,
	violatingDatabase,
	writeMigrations,
} from './lib/migration-safety-fixtures.ts';
import { sequenceCases } from './lib/migration-sequence-cases.ts';
import { startupRunnerCases } from './lib/migration-startup-cases.ts';

const failures: string[] = [];
function assert(condition: boolean, message: string): void {
	if (!condition) failures.push(message);
}

function cliCases(cli: ApplyModule): void {
	// 1. Clean apply records the content hash.
	const clean = writeMigrations(tempRoot('clean'), { '0001_base': BASE_SQL });
	cli.runMigrations(clean);
	const cleanRows = journalRows(clean.database);
	assert(
		cleanRows.length === 1 && cleanRows[0]?.content_hash === sha256(BASE_SQL),
		`1: clean apply should record content_hash ${sha256(BASE_SQL)}, got ${JSON.stringify(cleanRows)}`,
	);

	// 2. Legacy journal without content_hash.
	const legacy = writeMigrations(tempRoot('legacy'), {
		'0001_base': BASE_SQL,
		'0002_add': ADD_SQL,
	});
	const legacyDb = new Database(legacy.database);
	legacyDb.exec(BASE_SQL.replaceAll('--> statement-breakpoint', ''));
	legacyDb.exec(LEGACY_JOURNAL_SQL);
	legacyDb
		.query('INSERT INTO __drizzle_migrations (hash, created_at) VALUES (?, ?)')
		.run(sha256('0001_base'), 1);
	legacyDb.close();
	cli.runMigrations(legacy);
	const legacyRows = journalRows(legacy.database);
	assert(
		legacyRows.length === 2 &&
			legacyRows[0]?.content_hash === null &&
			legacyRows[1]?.content_hash === sha256(ADD_SQL),
		`2: legacy row should keep null and the new row get its hash, got ${JSON.stringify(legacyRows)}`,
	);

	// 3. Unknown applied hash refuses.
	const unknown = writeMigrations(tempRoot('unknown'), { '0001_base': BASE_SQL });
	const unknownDb = new Database(unknown.database);
	unknownDb.exec(LEGACY_JOURNAL_SQL);
	unknownDb
		.query('INSERT INTO __drizzle_migrations (hash, created_at) VALUES (?, ?)')
		.run(sha256('drizzle-kit-content'), 1);
	unknownDb.close();
	const unknownError = errorMessage(() => cli.runMigrations(unknown));
	assert(
		unknownError?.includes('matches no journal tag') === true,
		`3: unknown hash should refuse, got ${unknownError}`,
	);
	assert(
		count(unknown.database, "SELECT COUNT(*) AS n FROM sqlite_master WHERE name = 'parent'") ===
			0,
		'3: nothing should be applied after an unknown-hash refusal',
	);

	// 4. Orphaned .sql file refuses.
	const orphan = writeMigrations(
		tempRoot('orphan'),
		{ '0001_base': BASE_SQL, '0002_stray': ADD_SQL },
		['0002_stray'],
	);
	const orphanError = errorMessage(() => cli.runMigrations(orphan));
	assert(
		orphanError?.includes('Migration drift') === true,
		`4: orphaned file should refuse, got ${orphanError}`,
	);

	// 5. Foreign-key violation fails before COMMIT, with a control that the fixture violates.
	const control = new Database(':memory:');
	control.exec(BASE_SQL.replaceAll('--> statement-breakpoint', ''));
	control.exec('PRAGMA foreign_keys = OFF');
	control.exec('INSERT INTO `child` (`id`, `parent_id`) VALUES (1, 99)');
	assert(
		control.query('PRAGMA foreign_key_check').all().length === 1,
		'5: control fixture should report one violation',
	);
	control.close();
	const broken = writeMigrations(tempRoot('fk'), {
		'0001_base': BASE_SQL,
		'0002_break': BREAK_SQL,
	});
	const fkError = errorMessage(() => cli.runMigrations(broken));
	assert(
		fkError?.includes('Foreign key check failed in migration 0002_break') === true,
		`5: FK violation should fail, got ${fkError}`,
	);
	assert(
		journalRows(broken.database).length === 1,
		'5: the failed migration must not be recorded as applied',
	);
	assert(
		count(broken.database, 'SELECT COUNT(*) AS n FROM child') === 0,
		"5: the failed migration's rows must be rolled back",
	);

	// 6. Baseline records content hashes.
	const baseline = writeMigrations(tempRoot('baseline'), { '0001_base': BASE_SQL });
	cli.baselineMigration(baseline);
	const baselineRows = journalRows(baseline.database);
	assert(
		baselineRows[0]?.content_hash === sha256(BASE_SQL),
		`6: baseline should record content_hash, got ${JSON.stringify(baselineRows)}`,
	);
}

function startupCases(): void {
	// 7. No backup: refuse.
	const noBackup = violatingDatabase(false);
	const noBackupDb = new Database(noBackup.dbPath);
	const noBackupError = errorMessage(() =>
		assertPostMigrationIntegrity(noBackupDb, noBackup.dbPath, undefined),
	);
	noBackupDb.close();
	assert(
		noBackupError?.includes('no pre-migration backup exists') === true &&
			noBackupError.includes('Startup refused'),
		`7: no-backup failure should refuse startup, got ${noBackupError}`,
	);

	// 8. Failed restore: the backup path does not exist.
	const failed = violatingDatabase(false);
	const failedDb = new Database(failed.dbPath);
	const failedError = errorMessage(() =>
		assertPostMigrationIntegrity(failedDb, failed.dbPath, failed.backupPath),
	);
	assert(
		failedError?.includes('FAILED') === true && !failedError.includes('Database restored'),
		`8: failed restore should say so, got ${failedError}`,
	);

	// 9. Successful restore.
	const restored = violatingDatabase(true);
	const restoredDb = new Database(restored.dbPath);
	const restoredError = errorMessage(() =>
		assertPostMigrationIntegrity(restoredDb, restored.dbPath, restored.backupPath),
	);
	assert(
		restoredError?.includes('Database restored from the pre-migration backup') === true,
		`9: successful restore should say so, got ${restoredError}`,
	);
	assert(
		count(restored.dbPath, 'SELECT COUNT(*) AS n FROM child') === 0,
		'9: the restored file should be the clean backup',
	);

	// 10. Clean database passes.
	const cleanRoot = tempRoot('startup-clean');
	const cleanDb = new Database(join(cleanRoot, 'app.db'));
	cleanDb.exec(BASE_SQL.replaceAll('--> statement-breakpoint', ''));
	const cleanError = errorMessage(() =>
		assertPostMigrationIntegrity(cleanDb, join(cleanRoot, 'app.db'), undefined),
	);
	cleanDb.close();
	assert(cleanError === null, `10: a clean database should pass, got ${cleanError}`);
}

try {
	const cli = await loadCliCopy();
	cliCases(cli);
	retentionCase(cli, assert);
	retentionGuardsCase(assert);
	await historyCases(assert);
	startupCases();
	startupRunnerCases(assert);
	startupLockCases(assert);
	damageCases(assert);
	sequenceCases(cli, assert);
	noteCases(cli, assert);
} finally {
	removeTempRoots();
}

if (failures.length > 0) {
	console.error(`migration runner safety: ${failures.length} failure(s)`);
	for (const failure of failures) console.error(`  - ${failure}`);
	process.exit(1);
}
console.log('migration runner safety: all 29 checks passed');
