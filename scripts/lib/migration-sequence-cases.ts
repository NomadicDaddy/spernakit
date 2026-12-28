/**
 * Case 29 of scripts/test-migration-runner-safety.ts: a migration that rebuilds a table the way
 * Drizzle does (create, copy, drop, rename) keeps the highest id the table ever gave out, in the
 * CLI runner and in the startup runner, and so does a rollback file that rebuilds one.
 *
 * Deleted rows are what matters: when the newest one was deleted before the rebuild, the next row
 * must not get its id, or an old link opens somebody else's report. The same with every row
 * deleted, where the rebuilt table starts without any counter.
 */
import { Database } from 'bun:sqlite';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import type { Paths } from './migrate/types.ts';

import { runAutoMigrations } from '../../backend/src/db/autoMigrate.ts';
import { executeRollback } from './migrate/rollback.ts';
import { type ApplyModule, tempRoot, writeMigrations } from './migration-safety-fixtures.ts';

const ISSUED = 5;
const reportsTable = (name: string): string =>
	`CREATE TABLE \`${name}\` (\`id\` integer PRIMARY KEY AUTOINCREMENT NOT NULL, \`title\` text NOT NULL)`;
const BEFORE = { '0001_reports': `${reportsTable('reports')};` };
const REBUILD = {
	'0002_rebuild': [
		'PRAGMA foreign_keys=OFF;',
		`${reportsTable('__new_reports')};`,
		'INSERT INTO `__new_reports`("id", "title") SELECT "id", "title" FROM `reports`;',
		'DROP TABLE `reports`;',
		'ALTER TABLE `__new_reports` RENAME TO `reports`;',
		'PRAGMA foreign_keys=ON;',
	].join('--> statement-breakpoint\n'),
};

function insertReport(db: Database): number {
	const sql = "INSERT INTO reports (title) VALUES ('t') RETURNING id";
	return db.query<{ id: number }, []>(sql).get()?.id ?? 0;
}

/** Issue ids, delete the rows from `firstDeleted` up, rebuild, and insert one more row. */
function afterRebuild(
	run: (paths: Paths) => void,
	label: string,
	firstDeleted: number,
): { kept: number | undefined; next: number } {
	const root = tempRoot(`sequence-${label}`);
	const paths = writeMigrations(root, BEFORE);
	run(paths);
	const before = new Database(paths.database);
	for (let row = 0; row < ISSUED; row++) insertReport(before);
	before.query('DELETE FROM reports WHERE id >= ?').run(firstDeleted);
	before.close(true);

	run(writeMigrations(root, { ...BEFORE, ...REBUILD }));
	const after = new Database(paths.database);
	try {
		const kept = after.query<{ n: number }, []>('SELECT count(*) AS n FROM reports').get()?.n;
		return { kept, next: insertReport(after) };
	} finally {
		after.close(true);
	}
}

/** Roll the rebuild back with a file that rebuilds the table again, and insert one more row. */
function afterRollback(run: (paths: Paths) => void): number {
	const [tag, sql] = Object.entries(REBUILD)[0] ?? ['', ''];
	const paths = writeMigrations(tempRoot('sequence-rollback'), { ...BEFORE, ...REBUILD });
	run(paths);
	mkdirSync(paths.rollbacksDir, { recursive: true });
	writeFileSync(join(paths.rollbacksDir, `${tag}.rollback.sql`), sql);
	const db = new Database(paths.database);
	try {
		for (let row = 0; row < ISSUED; row++) insertReport(db);
		db.query('DELETE FROM reports WHERE id = ?').run(ISSUED);
		executeRollback(db, paths.rollbacksDir, tag, true);
		return insertReport(db);
	} finally {
		db.close(true);
	}
}

export function sequenceCases(
	cli: ApplyModule,
	assert: (condition: boolean, message: string) => void,
): void {
	const runners = {
		cli: (paths: Paths) => cli.runMigrations(paths),
		startup: (paths: Paths) => runAutoMigrations(paths.database, paths.migrationsDir),
	};
	for (const [name, run] of Object.entries(runners)) {
		for (const firstDeleted of [ISSUED, 1]) {
			const label = `${name}-from-${String(firstDeleted)}`;
			const { kept, next } = afterRebuild(run, label, firstDeleted);
			assert(
				kept === firstDeleted - 1 && next === ISSUED + 1,
				`29: ${label}: ${String(firstDeleted - 1)} rows stay and the next id is ${String(ISSUED + 1)}, got ${String(kept)} and ${String(next)}`,
			);
		}
	}
	const next = afterRollback(runners.cli);
	assert(
		next === ISSUED + 1,
		`29: after a rollback the next id is ${String(ISSUED + 1)}, got ${String(next)}`,
	);
}
