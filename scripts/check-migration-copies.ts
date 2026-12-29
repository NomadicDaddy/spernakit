#!/usr/bin/env bun
/**
 * check-migration-copies.ts
 *
 * Enforces: a migration that rebuilds a SQLite table copies only columns that the old table has.
 * No assertion ID: `docs/template/DEVELOPMENT.md` states it beside the migration workflow.
 *
 * When a table is rebuilt, drizzle-kit writes a step that copies the rows into the new table. If the table gets a new
 * column in the same migration, it writes that column into the step as well, although the old table lacks it. SQLite
 * takes the unknown name in double quotes as text, so every old row gets the column's name as its value. A test
 * database without rows never shows it.
 *
 * A copy step with more than plain column names can't be read here. A person checks it and names it with a reason in
 * backend/drizzle/checked-copies.json: { "<migration>.sql": { "<table>": "<reason>" } }. A reason that no step needs
 * anymore is a finding itself.
 *
 * Exit codes: 0 pass, 1 findings, 2 the migrations or the reasons can't be read.
 * Run: bun scripts/check-migration-copies.ts
 */
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { exit } from 'node:process';

import {
	type CheckedCopies,
	checkMigrationCopies,
	type Migration,
} from './lib/migration-copies.ts';

const FOLDER = 'backend/drizzle';

/** The migrations in the order the journal gives them, as the runner applies them. */
function readMigrations(folder: string): Migration[] {
	const journal = JSON.parse(readFileSync(resolve(folder, 'meta/_journal.json'), 'utf8')) as {
		entries: { idx: number; tag: string }[];
	};
	return [...journal.entries]
		.sort((a, b) => a.idx - b.idx)
		.map(({ tag }) => ({
			name: `${tag}.sql`,
			sql: readFileSync(resolve(folder, `${tag}.sql`), 'utf8'),
		}));
}

function readReasons(folder: string): CheckedCopies {
	const file = resolve(folder, 'checked-copies.json');
	if (!existsSync(file)) return {};
	const checked = JSON.parse(readFileSync(file, 'utf8')) as CheckedCopies;
	for (const [migration, tables] of Object.entries(checked))
		for (const [table, reason] of Object.entries(tables))
			if (typeof reason !== 'string' || reason.trim() === '')
				throw new Error(`checked-copies.json: ${migration}, "${table}" has no reason`);
	return checked;
}

export function runMigrationCopies(root = resolve(import.meta.dir, '..')): number {
	const folder = resolve(root, FOLDER);
	try {
		const migrations = readMigrations(folder);
		const { copies, errors, reviewed } = checkMigrationCopies(migrations, readReasons(folder));
		// The template ships migrations, so none means that they weren't found.
		if (migrations.length === 0) errors.push('meta/_journal.json: names no migration');
		if (errors.length > 0) {
			for (const error of errors) console.error(`- ${FOLDER}/${error}`);
			console.log(`[FAIL] check:migration-copies: ${String(errors.length)} finding(s).`);
			return 1;
		}
		console.log(
			`[OK] ${String(migrations.length)} migration(s) examined; ${String(copies - reviewed)} copy step(s) read only columns that the old table has, ${String(reviewed)} more checked by hand.`,
		);
		return 0;
	} catch (err) {
		console.error(`[FAIL] check:migration-copies couldn't run: ${String(err)}`);
		return 2;
	}
}

if (import.meta.main) exit(runMigrationCopies());
