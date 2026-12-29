/**
 * Case 30 of scripts/test-migration-runner-safety.ts: a table is rebuilt while rows of another table hang on it with
 * ON DELETE CASCADE. They stay however the migration turns foreign keys off, also with a person's note before the
 * pragma, in the CLI runner, the startup runner and a rollback. A pragma that shares a piece with other statements is
 * refused, because those would be skipped along with it. With each name and value below the runner sets what SQLite
 * would, or refuses the file.
 */
import { Database } from 'bun:sqlite';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import type { Paths } from './migrate/types.ts';

import { runAutoMigrations } from '../../backend/src/db/autoMigrate.ts';
import { splitStatements, turnsForeignKeysOff } from '../../backend/src/db/migrate/statements.ts';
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
	'a comment for a space': ['PRAGMA/**/foreign_keys=OFF;', ...REBUILD],
	'a note about it elsewhere': [
		'PRAGMA foreign_keys=OFF;',
		`${REBUILD[0] ?? ''} -- needs PRAGMA foreign_keys=OFF`,
		`/* after PRAGMA foreign_keys=OFF */ ${REBUILD[1] ?? ''}`,
		"INSERT INTO `__new_boards` SELECT 2 WHERE 'it''s -- PRAGMA foreign_keys=ON' = '';",
		...REBUILD.slice(2),
	],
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
	'a comment inside, a quoted name': ["PRAGMA/* why */'foreign_keys'=OFF;", ...REBUILD],
	'another statement after it': [
		`PRAGMA foreign_keys=OFF; ${REBUILD[0] ?? ''}`,
		...REBUILD.slice(1),
	],
	'another statement before it': [
		`${REBUILD[0] ?? ''} PRAGMA foreign_keys=OFF;`,
		...REBUILD.slice(1),
	],
	'a quoted name after a text with a dash': [
		`INSERT INTO boards SELECT 2 WHERE '-- a' = ''; PRAGMA "foreign_keys"=OFF;`,
		...REBUILD,
	],
	'a word SQLite reads as off': ['PRAGMA foreign_keys = disabled;', ...REBUILD],
};

const NAMES = [
	' foreign_keys',
	' main.foreign_keys',
	' /* why */ foreign_keys',
	'/**/foreign_keys',
	' -- why\n foreign_keys',
	...['"', '`', "'"].flatMap((q) => [
		`${q}foreign_keys${q}`,
		` ${q}main${q}.${q}foreign_keys${q}`,
	]),
	'[foreign_keys]',
	' [main] . [foreign_keys]',
];
const VALUES = [
	'OFF',
	'on',
	'no',
	'yes',
	'false',
	'true',
	'0',
	'1',
	'2',
	'00',
	'0x0',
	'0.0',
	'-0',
	'+1',
];
VALUES.push(
	"'OFF'",
	'"off"',
	'disabled',
	'none',
	'enabled',
	'OFF /* why */',
	'/* why */ OFF',
	'OFF;',
);

/** Each name with each value, against SQLite itself. Returns those where the runner would set something else. */
function spellings(): { accepted: number; refused: number; wrong: string[] } {
	const result = { accepted: 0, refused: 0, wrong: [] as string[] };
	const db = new Database(':memory:');
	for (const name of NAMES)
		for (const value of VALUES)
			for (const sql of [
				`PRAGMA${name}=${value}`,
				`pragma${name} (${value.replace(';', '')})`,
			]) {
				db.exec('PRAGMA foreign_keys = ON');
				if (errorMessage(() => db.exec(sql)) !== null) continue;
				const state = db.query<{ foreign_keys: number }, []>('PRAGMA foreign_keys').get();
				let isOff = false;
				if (
					errorMessage(() => (isOff = turnsForeignKeysOff(splitStatements(sql), 'x'))) !==
					null
				)
					result.refused++;
				else if (isOff === (state?.foreign_keys === 0)) result.accepted++;
				else result.wrong.push(sql);
			}
	db.close(true);
	return result;
}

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
	const { accepted, refused, wrong } = spellings();
	assert(
		wrong.length === 0 && accepted > 50 && refused > 50,
		`30: each spelling below does what SQLite does or is refused: ${String(accepted)} accepted, ${String(refused)} refused, wrong: ${wrong.slice(0, 5).join(' | ')}`,
	);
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
