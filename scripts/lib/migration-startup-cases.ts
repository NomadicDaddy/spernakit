/**
 * Startup-runner cases for test-migration-runner-safety (sqlite-startup-migration-runner-fails-open):
 * the real runAutoMigrations against fixture migration folders.
 * 13. A pre-migration backup that cannot be written refuses startup: no migration SQL runs, no
 *     pending migration is recorded, and the previous backup is left byte for byte.
 * 14. A backup that can be written replaces the previous one, the migration applies, and no pending
 *     snapshot file is left behind.
 * 15. A missing journal with .sql files present refuses startup, naming the journal and the files,
 *     before the database is touched.
 * 16. An empty journal with .sql files present refuses the same way.
 * 17. No journal and no .sql files is a genuine no-op.
 */
import { Database } from 'bun:sqlite';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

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
const appliedRows = (db: string): number =>
	count(db, 'SELECT COUNT(*) AS n FROM __drizzle_migrations');
const hasNameColumn = (db: string): boolean =>
	count(db, "SELECT COUNT(*) AS n FROM pragma_table_info('parent') WHERE name = 'name'") === 1;

/** A database with the base migration applied and one parent row, plus a previous backup file. */
function baseDatabase(label: string): { backup: string; db: string; root: string } {
	const root = tempRoot(label);
	const first = writeMigrations(root, { '0000_base': BASE_SQL });
	runAutoMigrations(first.database, first.migrationsDir);
	const db = first.database;
	const handle = new Database(db);
	handle.run('INSERT INTO parent (id) VALUES (1)');
	handle.close();
	const backup = `${db}.pre-migrate.bak`;
	writeFileSync(backup, PREVIOUS_BACKUP);
	return { backup, db, root };
}

function backupCases(assert: Assert): void {
	// 13. A blocked backup destination.
	const blocked = baseDatabase('startup-blocked-backup');
	mkdirSync(join(`${blocked.backup}.tmp`, 'occupied'), { recursive: true });
	const next = writeMigrations(blocked.root, { '0000_base': BASE_SQL, '0001_add': ADD_SQL });
	const blockedError = errorMessage(() => runAutoMigrations(next.database, next.migrationsDir));
	assert(
		blockedError?.includes(`Pre-migration backup to ${blocked.backup} failed`) === true &&
			blockedError.includes('No migration was applied. Startup refused.'),
		`13: a failed backup should refuse startup naming its path, got ${String(blockedError)}`,
	);
	assert(!hasNameColumn(blocked.db), '13: no migration SQL ran after the failed backup');
	assert(appliedRows(blocked.db) === 1, '13: no pending migration was recorded as applied');
	assert(parentRows(blocked.db) === 1, '13: the existing rows are intact');
	assert(
		existsSync(blocked.backup) && readFileSync(blocked.backup, 'utf8') === PREVIOUS_BACKUP,
		'13: the previous backup is left byte for byte',
	);

	// 14. A backup that can be written.
	const ok = baseDatabase('startup-good-backup');
	const okNext = writeMigrations(ok.root, { '0000_base': BASE_SQL, '0001_add': ADD_SQL });
	const okError = errorMessage(() => runAutoMigrations(okNext.database, okNext.migrationsDir));
	assert(
		okError === null,
		`14: a writable backup should let the migration apply, got ${String(okError)}`,
	);
	assert(hasNameColumn(ok.db) && appliedRows(ok.db) === 2, '14: the pending migration applied');
	assert(parentRows(ok.db) === 1, '14: the existing rows survive the migration');
	assert(!existsSync(`${ok.backup}.tmp`), '14: no pending snapshot file is left behind');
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
}

export function startupRunnerCases(assert: Assert): void {
	backupCases(assert);
	journalCases(assert);
}
