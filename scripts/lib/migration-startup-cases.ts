/**
 * Startup-runner cases for test-migration-runner-safety (sqlite-startup-migration-runner-fails-open):
 * the real runAutoMigrations against fixture migration folders.
 * 13. A pre-migration backup that cannot be published (a directory holds the backup path) refuses
 *     startup: no migration SQL runs, no pending migration is recorded, the rows are intact, the
 *     previous backup's content is left byte for byte, and no pending snapshot is left behind.
 * 13b. The same on a database whose ledger predates content_hash: the ledger is not altered, so a
 *     refused startup changes no schema at all (Roger #70008).
 * 14. A backup that can be written lets the migration apply and is removed after it; a file at the
 *     old fixed `<backup>.tmp` path is never touched, because each run writes its own pending name.
 * 15. A missing journal with .sql files present refuses startup, naming the journal and the files,
 *     before the database is touched.
 * 16. An empty journal with .sql files present refuses the same way.
 * 17. No journal and no .sql files is a genuine no-op.
 * 18. A migrations folder that exists but cannot be listed refuses startup instead of reading as
 *     "no migrations".
 */
import { Database } from 'bun:sqlite';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

import { runAutoMigrations } from '../../backend/src/db/migrate/runner.ts';
import {
	ADD_SQL,
	BASE_SQL,
	count,
	errorMessage,
	tempRoot,
	writeMigrations,
} from './migration-safety-fixtures.ts';

type Assert = (condition: boolean, message: string) => void;

const PREVIOUS_BACKUP = 'previous backup bytes';
const parentRows = (db: string): number => count(db, 'SELECT COUNT(*) AS n FROM parent');
export const appliedRows = (db: string): number =>
	count(db, 'SELECT COUNT(*) AS n FROM __drizzle_migrations');
export const hasNameColumn = (db: string): boolean =>
	count(db, "SELECT COUNT(*) AS n FROM pragma_table_info('parent') WHERE name = 'name'") === 1;
const hasContentHash = (db: string): boolean =>
	count(
		db,
		"SELECT COUNT(*) AS n FROM pragma_table_info('__drizzle_migrations') WHERE name = 'content_hash'",
	) === 1;
/** Pending snapshot files beside the database other than `keep`. */
const pendingFiles = (db: string, keep = ''): string[] =>
	readdirSync(dirname(db)).filter((f) => f.endsWith('.tmp') && f !== keep);

/** A database with the base migration applied and one parent row. */
export function baseDatabase(label: string): { backup: string; db: string; root: string } {
	const root = tempRoot(label);
	const first = writeMigrations(root, { '0000_base': BASE_SQL });
	runAutoMigrations(first.database, first.migrationsDir);
	const handle = new Database(first.database);
	handle.run('INSERT INTO parent (id) VALUES (1)');
	handle.close();
	return { backup: `${first.database}.pre-migrate.bak`, db: first.database, root };
}

/** Put a directory at the backup path so publishing a new backup over it fails. */
function blockBackup(backup: string): string {
	mkdirSync(backup);
	const marker = join(backup, 'previous');
	writeFileSync(marker, PREVIOUS_BACKUP);
	return marker;
}

function blockedCase(assert: Assert, label: string, legacyLedger: boolean): void {
	const t = baseDatabase(label);
	if (legacyLedger) {
		const handle = new Database(t.db);
		handle.run('ALTER TABLE __drizzle_migrations DROP COLUMN content_hash');
		handle.close();
	}
	const marker = blockBackup(t.backup);
	const next = writeMigrations(t.root, { '0000_base': BASE_SQL, '0001_add': ADD_SQL });
	const error = errorMessage(() => runAutoMigrations(next.database, next.migrationsDir));
	const n = legacyLedger ? '13b' : '13';
	assert(
		error?.includes(`Pre-migration backup to ${t.backup} failed`) === true &&
			error.includes('No migration was applied. Startup refused.'),
		`${n}: a failed backup should refuse startup naming its path, got ${String(error)}`,
	);
	assert(!hasNameColumn(t.db), `${n}: no migration SQL ran after the failed backup`);
	assert(appliedRows(t.db) === 1, `${n}: no pending migration was recorded as applied`);
	assert(parentRows(t.db) === 1, `${n}: the existing rows are intact`);
	assert(
		readFileSync(marker, 'utf8') === PREVIOUS_BACKUP,
		`${n}: the previous backup is left as it was`,
	);
	assert(pendingFiles(t.db).length === 0, `${n}: no pending snapshot is left behind`);
	if (legacyLedger)
		assert(!hasContentHash(t.db), '13b: the pre-content_hash ledger is not altered');
}

function backupCases(assert: Assert): void {
	blockedCase(assert, 'startup-blocked-backup', false);
	blockedCase(assert, 'startup-blocked-legacy-ledger', true);

	// 14. A writable backup, beside a foreign file at the old fixed pending path.
	const ok = baseDatabase('startup-good-backup');
	writeFileSync(ok.backup, PREVIOUS_BACKUP);
	const foreign = `${ok.backup}.tmp`;
	writeFileSync(foreign, 'another run');
	const okNext = writeMigrations(ok.root, { '0000_base': BASE_SQL, '0001_add': ADD_SQL });
	const okError = errorMessage(() => runAutoMigrations(okNext.database, okNext.migrationsDir));
	assert(
		okError === null,
		`14: a writable backup should let the migration apply, got ${String(okError)}`,
	);
	assert(hasNameColumn(ok.db) && appliedRows(ok.db) === 2, '14: the pending migration applied');
	assert(parentRows(ok.db) === 1, '14: the existing rows survive the migration');
	assert(!existsSync(ok.backup), '14: the backup is removed after a successful migration');
	assert(
		existsSync(foreign) && readFileSync(foreign, 'utf8') === 'another run',
		'14: a file at the old fixed pending path is untouched',
	);
	assert(
		pendingFiles(ok.db, basename(foreign)).length === 0,
		'14: no pending snapshot of this run is left',
	);
}

function journalCases(assert: Assert): void {
	// 15. A missing journal with .sql files.
	const missing = baseDatabase('startup-missing-journal');
	const paths = writeMigrations(missing.root, { '0000_base': BASE_SQL, '0001_add': ADD_SQL });
	rmSync(paths.journalPath);
	const missingError = errorMessage(() => runAutoMigrations(paths.database, paths.migrationsDir));
	assert(
		missingError?.includes(`journal at ${paths.journalPath} is missing`) === true &&
			missingError.includes('0001_add.sql'),
		`15: a missing journal with .sql files should refuse, got ${String(missingError)}`,
	);
	assert(
		!hasNameColumn(missing.db) && appliedRows(missing.db) === 1,
		'15: the database is untouched',
	);

	// 16. An empty journal with .sql files.
	const empty = baseDatabase('startup-empty-journal');
	const emptyPaths = writeMigrations(empty.root, { '0000_base': BASE_SQL, '0001_add': ADD_SQL });
	writeFileSync(
		emptyPaths.journalPath,
		JSON.stringify({ dialect: 'sqlite', entries: [], version: '7' }),
	);
	const emptyError = errorMessage(() =>
		runAutoMigrations(emptyPaths.database, emptyPaths.migrationsDir),
	);
	assert(
		emptyError?.includes('has no entries') === true && emptyError.includes('0000_base.sql'),
		`16: an empty journal with .sql files should refuse, got ${String(emptyError)}`,
	);
	assert(
		!hasNameColumn(empty.db) && appliedRows(empty.db) === 1,
		'16: the database is untouched',
	);

	// 17. No journal and no .sql files.
	const bare = tempRoot('startup-no-migrations');
	const bareDir = join(bare, 'drizzle');
	mkdirSync(bareDir);
	const bareError = errorMessage(() => runAutoMigrations(join(bare, 'app.db'), bareDir));
	assert(
		bareError === null,
		`17: no journal and no .sql files is a no-op, got ${String(bareError)}`,
	);

	// 18. A migrations "folder" that exists but cannot be listed (a file stands at its path).
	const unreadable = baseDatabase('startup-unreadable-folder');
	const fileAsDir = join(unreadable.root, 'not-a-folder');
	writeFileSync(fileAsDir, 'a file where the migrations folder should be');
	const unreadableError = errorMessage(() => runAutoMigrations(unreadable.db, fileAsDir));
	assert(
		unreadableError !== null && unreadableError.includes(fileAsDir),
		`18: an unlistable migrations folder should refuse naming it, got ${String(unreadableError)}`,
	);
	assert(appliedRows(unreadable.db) === 1, '18: the database is untouched');
}

export function startupRunnerCases(assert: Assert): void {
	backupCases(assert);
	journalCases(assert);
}
