/**
 * Damaged-database cases for test-migration-runner-safety: a migration that leaves the database
 * failing its checks never reaches a running application, on this start or the next one.
 * 24. A migration that inserts a row its CHECK forbids (checks switched off by the migration) is
 *     rolled back with its ledger row, and the next start refuses it again. 24b: also when the
 *     migration leaves the checks off, which hides the row from integrity_check until they are on.
 * 25. The same for a migration that drops the unique index a foreign key needs, where
 *     foreign_key_check throws instead of listing rows.
 * 26. A backup left by a start whose restore failed makes the next start check the database even
 *     with nothing pending: it refuses while the damage is there, and removes the backup once the
 *     database passes.
 * 27. app.ts migrates before it opens the application's connection, which on Windows would keep
 *     the file from being restored.
 * 28. A CLI rollback that rebuilds a parent table with foreign keys off keeps the child rows and
 *     turns foreign keys on again; one that leaves a violation is undone and stays applied, also
 *     when it leaves CHECK constraints off.
 */
import { Database } from 'bun:sqlite';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { runAutoMigrations } from '../../backend/src/db/migrate/runner.ts';
import { executeRollback } from './migrate/rollback.ts';
import {
	count,
	errorMessage,
	sha256,
	tempRoot,
	writeMigrations,
} from './migration-safety-fixtures.ts';

type Assert = (condition: boolean, message: string) => void;

const BREAKPOINT = '\n--> statement-breakpoint\n';
const SCHEMA_SQL = [
	'CREATE TABLE `parent` (`id` integer PRIMARY KEY NOT NULL, `code` text)',
	'CREATE UNIQUE INDEX `parent_code` ON `parent` (`code`)',
	'CREATE TABLE `child` (`id` integer PRIMARY KEY NOT NULL, `parent_code` text REFERENCES `parent`(`code`) ON DELETE CASCADE, `size` integer CHECK (`size` > 0))',
].join(BREAKPOINT);
const BREAK_CHECK = [
	'PRAGMA ignore_check_constraints=ON',
	'INSERT INTO `child` (`id`, `size`) VALUES (2, -5)',
];
const CHECKS_LEFT_OFF_SQL = BREAK_CHECK.join(BREAKPOINT);
const CHECK_SQL = [...BREAK_CHECK, 'PRAGMA ignore_check_constraints=OFF'].join(BREAKPOINT);
const DROP_INDEX_SQL = 'DROP INDEX `parent_code`';
const REBUILD_PARENT = [
	'CREATE TABLE `__new_parent` (`id` integer PRIMARY KEY NOT NULL, `code` text)',
	'INSERT INTO `__new_parent` SELECT `id`, `code` FROM `parent`',
	'DROP TABLE `parent`',
	'ALTER TABLE `__new_parent` RENAME TO `parent`',
	'CREATE UNIQUE INDEX `parent_code` ON `parent` (`code`)',
];

const children = (db: string): number => count(db, 'SELECT COUNT(*) AS n FROM child');
const applied = (db: string): number => count(db, 'SELECT COUNT(*) AS n FROM __drizzle_migrations');

/** A database at the base schema with one parent and one child. */
function seededDatabase(label: string): { db: string; root: string } {
	const root = tempRoot(label);
	const { database, migrationsDir } = writeMigrations(root, { '0000_base': SCHEMA_SQL });
	runAutoMigrations(database, migrationsDir);
	const handle = new Database(database);
	handle.run("INSERT INTO parent (id, code) VALUES (1, 'a')");
	handle.run("INSERT INTO child (id, parent_code, size) VALUES (1, 'a', 1)");
	handle.close();
	return { db: database, root };
}

function damagingMigrationCase(assert: Assert, n: string, sql: string, reason: string): void {
	const { db, root } = seededDatabase(`damage-${n}`);
	const next = writeMigrations(root, { '0000_base': SCHEMA_SQL, '0001_damage': sql });
	// A second connection in use, which on Windows keeps the database file from being replaced.
	const other = new Database(db);
	other.query('SELECT * FROM parent').all();
	for (const start of ['first', 'second']) {
		const error = errorMessage(() => runAutoMigrations(next.database, next.migrationsDir));
		assert(
			error?.includes('0001_damage') === true && error.includes(reason),
			`${n}: the ${start} start should refuse the migration by name, got ${String(error)}`,
		);
	}
	other.close();
	assert(applied(db) === 1, `${n}: the damaging migration must not be recorded as applied`);
	assert(children(db) === 1, `${n}: the damaging migration's rows must be rolled back`);
	assert(
		count(db, "SELECT COUNT(*) AS n FROM sqlite_master WHERE name = 'parent_code'") === 1,
		`${n}: the schema must be as it was`,
	);
}

function leftoverBackupCase(assert: Assert): void {
	const { db, root } = seededDatabase('damage-leftover');
	const { migrationsDir } = writeMigrations(root, { '0000_base': SCHEMA_SQL });
	const backup = `${db}.pre-migrate.bak`;
	const handle = new Database(db);
	handle.query('VACUUM INTO ?').run(backup);
	handle.exec('PRAGMA foreign_keys = OFF');
	handle.run("INSERT INTO child (id, parent_code, size) VALUES (2, 'missing', 1)");
	handle.close();
	const error = errorMessage(() => runAutoMigrations(db, migrationsDir));
	assert(
		error?.includes(backup) === true && error.includes('Startup refused'),
		`26: a damaged database beside a leftover backup should refuse, got ${String(error)}`,
	);
	assert(existsSync(backup), '26: the refusing start must keep the backup');
	const repair = new Database(db);
	repair.run('DELETE FROM child WHERE id = 2');
	repair.close();
	const repaired = errorMessage(() => runAutoMigrations(db, migrationsDir));
	assert(repaired === null, `26: a repaired database should start, got ${String(repaired)}`);
	assert(!existsSync(backup), '26: the backup is removed once the database passes');
}

function startupOrderCase(assert: Assert): void {
	const app = readFileSync(resolve(import.meta.dir, '../../backend/src/app.ts'), 'utf8');
	const migrate = app.indexOf('runAutoMigrations(absoluteDbPath');
	const open = app.indexOf('initializeDatabase(absoluteDbPath');
	assert(
		migrate > 0 && open > migrate,
		'27: app.ts should migrate before it opens the application connection',
	);
}

function rollbackCases(assert: Assert): void {
	const tag = '0001_later';
	const { db, root } = seededDatabase('damage-rollback');
	const rollbacksDir = join(root, 'drizzle', 'rollbacks');
	mkdirSync(rollbacksDir);
	const writeRollback = (statements: string[]): void =>
		writeFileSync(
			join(rollbacksDir, `${tag}.rollback.sql`),
			['PRAGMA foreign_keys=OFF', ...statements, 'PRAGMA foreign_keys=ON'].join(BREAKPOINT),
		);
	const handle = new Database(db);
	handle.exec('PRAGMA foreign_keys = ON');
	const recorded = (): number => applied(db);
	const foreignKeysOn = (): boolean =>
		handle.query<{ foreign_keys: number }, []>('PRAGMA foreign_keys').get()?.foreign_keys === 1;
	handle.run('INSERT INTO __drizzle_migrations (hash, created_at) VALUES (?, 1)', [sha256(tag)]);

	writeRollback(["INSERT INTO child (id, parent_code, size) VALUES (9, 'missing', 1)"]);
	const error = errorMessage(() => executeRollback(handle, rollbacksDir, tag, true));
	assert(
		error?.includes('Foreign key check failed') === true,
		`28: a rollback that leaves a violation should fail, got ${String(error)}`,
	);
	assert(recorded() === 2 && children(db) === 1, '28: a failed rollback changes nothing');
	assert(foreignKeysOn(), '28: foreign keys are on again after a failed rollback');

	writeRollback(BREAK_CHECK);
	const unchecked = errorMessage(() => executeRollback(handle, rollbacksDir, tag, true));
	assert(
		unchecked?.includes('integrity check failed') === true,
		`28: a rollback that leaves CHECK constraints off should be checked, got ${String(unchecked)}`,
	);
	assert(recorded() === 2 && children(db) === 1, '28: that rollback changes nothing either');

	writeRollback(REBUILD_PARENT);
	const rebuilt = errorMessage(() => executeRollback(handle, rollbacksDir, tag, true));
	assert(rebuilt === null, `28: a clean rebuild should roll back, got ${String(rebuilt)}`);
	assert(children(db) === 1, '28: rebuilding the parent keeps the child rows');
	assert(recorded() === 1, '28: the rolled-back migration is no longer recorded');
	assert(foreignKeysOn(), '28: foreign keys are on again after a rollback');
	handle.close();
}

export function damageCases(assert: Assert): void {
	damagingMigrationCase(assert, '24', CHECK_SQL, 'CHECK constraint failed');
	damagingMigrationCase(assert, '24b', CHECKS_LEFT_OFF_SQL, 'CHECK constraint failed');
	damagingMigrationCase(assert, '25', DROP_INDEX_SQL, 'foreign key mismatch');
	leftoverBackupCase(assert);
	startupOrderCase(assert);
	rollbackCases(assert);
}
