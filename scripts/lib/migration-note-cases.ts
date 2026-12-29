/**
 * Case 30 of scripts/test-migration-runner-safety.ts: a table is rebuilt while rows of another table hang on it with
 * ON DELETE CASCADE. They stay however the migration turns foreign keys off, also with a person's note before the
 * pragma, in the CLI runner, the startup runner and a rollback. A pragma that shares a piece with other statements is
 * refused, because those would be skipped along with it.
 */
import { Database } from 'bun:sqlite';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import type { Paths } from './migrate/types.ts';

import { runAutoMigrations } from '../../backend/src/db/autoMigrate.ts';
import { executeRollback } from './migrate/rollback.ts';
import {
	type ApplyModule,
	errorMessage,
	journalRows,
	tempRoot,
	writeMigrations,
} from './migration-safety-fixtures.ts';

const BREAKPOINT = '--> statement-breakpoint\n';
const BOARDS = 'CREATE TABLE `boards` (`id` integer PRIMARY KEY NOT NULL);';
const BEFORE = {
	'0001_boards': [
		BOARDS,
		'CREATE TABLE `cards` (`id` integer PRIMARY KEY NOT NULL, `board_id` integer NOT NULL REFERENCES `boards`(`id`) ON DELETE CASCADE);',
	].join(BREAKPOINT),
};
const REBUILD = [
	BOARDS.replace('boards', '__new_boards'),
	'INSERT INTO `__new_boards`("id") SELECT "id" FROM `boards`;',
	'DROP TABLE `boards`;',
	'ALTER TABLE `__new_boards` RENAME TO `boards`;',
	'PRAGMA foreign_keys=ON;',
];
const CARDS = 3;

const KEPT: Record<string, string[]> = {
	'a block note': ['/* rebuilt\n   by hand */ PRAGMA foreign_keys=OFF;', ...REBUILD],
	'a note after it': ['PRAGMA foreign_keys=OFF; -- see the record', ...REBUILD],
	'a note line': [
		'-- the new column has a value\n\n-- see the record\nPRAGMA foreign_keys=OFF;',
		...REBUILD,
	],
	'as drizzle-kit writes it': ['PRAGMA foreign_keys=OFF;', ...REBUILD],
	'in brackets': ['PRAGMA foreign_keys(off);', ...REBUILD],
	zero: ['pragma foreign_keys = 0', ...REBUILD],
};
const REFUSED: Record<string, string[]> = {
	'another statement after it': [
		`PRAGMA foreign_keys=OFF; ${REBUILD[0] ?? ''}`,
		...REBUILD.slice(1),
	],
	'another statement before it': [
		`${REBUILD[0] ?? ''} PRAGMA foreign_keys=OFF;`,
		...REBUILD.slice(1),
	],
};

function withCards(root: string, run: (paths: Paths) => void): Paths {
	const paths = writeMigrations(root, BEFORE);
	run(paths);
	const db = new Database(paths.database);
	db.exec('INSERT INTO boards VALUES (1)');
	for (let id = 1; id <= CARDS; id++) db.query('INSERT INTO cards VALUES (?, 1)').run(id);
	db.close(true);
	return paths;
}

function cardsLeft(database: string): number {
	const db = new Database(database);
	try {
		return db.query<{ n: number }, []>('SELECT count(*) AS n FROM cards').get()?.n ?? -1;
	} finally {
		db.close(true);
	}
}

/** The same rebuild as a rollback file; foreign keys have to be on again afterward. */
function afterRollback(
	run: (paths: Paths) => void,
	statements: string[],
): { left: number; on: boolean } {
	const paths = withCards(tempRoot('note-rollback'), run);
	mkdirSync(paths.rollbacksDir, { recursive: true });
	writeFileSync(
		join(paths.rollbacksDir, '0001_boards.rollback.sql'),
		statements.join(BREAKPOINT),
	);
	const db = new Database(paths.database);
	db.exec('PRAGMA foreign_keys = ON');
	try {
		executeRollback(db, paths.rollbacksDir, '0001_boards', true);
		const on = db.query<{ foreign_keys: number }, []>('PRAGMA foreign_keys').get();
		const left = db.query<{ n: number }, []>('SELECT count(*) AS n FROM cards').get();
		return { left: left?.n ?? -1, on: on?.foreign_keys === 1 };
	} finally {
		db.close(true);
	}
}

/** A database that has a migration's table, index and column already, as after db:push: they are skipped. */
function errorOnExisting(run: (paths: Paths) => void): null | string {
	const paths = writeMigrations(tempRoot('note-existing'), {
		'0001_boards': [
			`-- the boards\n${BOARDS}`,
			'/* found by name */ CREATE INDEX `boards_id` ON `boards` (`id`);',
			'-- shown in the list\nALTER TABLE `boards` ADD `title` text;',
		].join(BREAKPOINT),
	});
	const db = new Database(paths.database);
	db.exec(`${BOARDS} CREATE INDEX boards_id ON boards (id); ALTER TABLE boards ADD title text;`);
	db.close(true);
	return errorMessage(() => run(paths));
}

export function noteCases(
	cli: ApplyModule,
	assert: (condition: boolean, message: string) => void,
): void {
	const runners = {
		cli: (paths: Paths) => cli.runMigrations(paths),
		startup: (paths: Paths) => runAutoMigrations(paths.database, paths.migrationsDir),
	};
	for (const [runner, run] of Object.entries(runners)) {
		const existing = errorOnExisting(run);
		assert(
			existing === null,
			`30: ${runner}: a note doesn't hide what is there already, ${existing ?? 'no error'}`,
		);
		for (const [name, statements] of Object.entries({ ...KEPT, ...REFUSED })) {
			const root = tempRoot(`note-${runner}`);
			const { database } = withCards(root, run);
			const files = { ...BEFORE, '0002_rebuild': statements.join(BREAKPOINT) };
			const error = errorMessage(() => run(writeMigrations(root, files)));
			const left = cardsLeft(database);
			const applied = journalRows(database).length;
			const isRight =
				name in REFUSED
					? error?.includes(
							'0002_rebuild.sql: PRAGMA foreign_keys has to stand alone',
						) === true && applied === 1
					: error === null && applied === 2;
			assert(
				left === CARDS && isRight,
				`30: ${runner}, ${name}: ${String(left)} of ${String(CARDS)} rows stay, ${String(applied)} applied, ${error ?? 'no error'}`,
			);
		}
	}
	for (const [name, statements] of Object.entries(KEPT)) {
		const { left, on } = afterRollback(runners.cli, statements);
		assert(
			left === CARDS && on,
			`30: rollback, ${name}: ${String(left)} of ${String(CARDS)} rows stay, foreign keys ${on ? 'on' : 'off'}`,
		);
	}
}
