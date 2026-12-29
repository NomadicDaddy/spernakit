#!/usr/bin/env bun
/** The check of copied columns finds the fault however the name is written, and lets a right rebuild pass. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exit } from 'node:process';

import { runMigrationCopies } from './check-migration-copies.ts';
import { type CheckedCopies, checkMigrationCopies } from './lib/migration-copies.ts';

const BREAKPOINT = '\n--> statement-breakpoint\n';
const failures: string[] = [];
let checks = 0;

function assert(condition: boolean, message: string): void {
	if (condition) checks++;
	else failures.push(message);
}

/** Two migrations: a table, then its rebuild with the new column "kind", copied by the given SELECT list. */
function rebuild(select: string, checked?: CheckedCopies): string[] {
	const { copies, errors, reviewed } = checkMigrationCopies(
		[
			{ name: '1.sql', sql: 'CREATE TABLE `notes` (`id` integer, `text` text);' },
			{
				name: '2.sql',
				sql: [
					'CREATE TABLE `__new_notes` (`id` integer, `text` text, `kind` text);',
					`INSERT INTO \`__new_notes\`("id", "text", "kind") SELECT ${select} FROM \`notes\`;`,
					'DROP TABLE `notes`;',
					'ALTER TABLE `__new_notes` RENAME TO `notes`;',
				].join(BREAKPOINT),
			},
		],
		checked,
	);
	assert(copies === 1, `${select}: one copy step is counted, not ${String(copies)}`);
	assert(
		reviewed === (checked && errors.length === 0 ? 1 : 0),
		`${select}: what a person checked is counted apart, not as read: ${String(reviewed)}`,
	);
	return errors;
}

for (const select of ['"id", "text", "kind"', '`id`, `text`, `kind`', 'id, text, kind']) {
	const errors = rebuild(select);
	assert(
		errors.length === 1 &&
			['2.sql', '"notes"', '"kind"'].every((word) => errors[0]?.includes(word)),
		`${select}: the new column is found, with file, table and column: ${errors.join('; ')}`,
	);
}
for (const value of ['NULL', "'plain'", '0', '-1.5', 'CURRENT_TIMESTAMP', 'rowid', 'TEXT']) {
	const errors = rebuild(`"id", "text", ${value}`);
	assert(errors.length === 0, `${value} is a value on purpose: ${errors.join('; ')}`);
}
for (const select of ['"id", "text", lower("text")', '"id", "text", "id" || "text"']) {
	const errors = rebuild(select);
	assert(
		errors.length === 1 && errors[0]?.includes('name it with a reason') === true,
		`${select}: what can't be read doesn't pass: ${errors.join('; ')}`,
	);
	assert(
		rebuild(select, { '2.sql': { notes: 'read by hand' } }).length === 0,
		`${select}: a person's reason lets it pass`,
	);
}
const pragma = checkMigrationCopies([
	{ name: '1.sql', sql: 'PRAGMA foreign_keys=OFF;' },
	{ name: '2.sql', sql: 'PRAGMA foreign_keys=OFF; CREATE TABLE `notes` (`id` integer);' },
]).errors;
assert(
	pragma.length === 1 && pragma[0]?.startsWith('2.sql: PRAGMA foreign_keys') === true,
	`a pragma that the runners refuse is found, a plain one isn't: ${pragma.join('; ')}`,
);
assert(
	rebuild('"id", "text", "kind"', { '2.sql': { notes: 'wrong' } }).length === 2,
	"a reason can't excuse a column that isn't there, and is named as idle itself",
);

// However the step is written, it is counted, and what isn't the plain form needs a person.
const FAULT = '("id", "kind") SELECT "id", "kind" FROM `a`;';
const FORMS: [name: string, statement: string, finding: string][] = [
	[
		'a note before it',
		`-- kind is new\n/* see the record */\nINSERT INTO \`__new_a\`${FAULT}`,
		'reads "kind"',
	],
	['OR REPLACE', `INSERT OR REPLACE INTO \`__new_a\`${FAULT}`, 'name it with a reason'],
	['OR IGNORE', `INSERT OR IGNORE INTO \`__new_a\`${FAULT}`, 'name it with a reason'],
	['REPLACE INTO', `REPLACE INTO \`__new_a\`${FAULT}`, 'name it with a reason'],
	['the schema before it', `INSERT INTO main.\`__new_a\`${FAULT}`, 'name it with a reason'],
	[
		'a statement before it',
		`DELETE FROM a; INSERT INTO \`__new_a\`${FAULT}`,
		'name it with a reason',
	],
	[
		'a statement after it',
		`INSERT INTO \`__new_a\`${FAULT} DELETE FROM a;`,
		'name it with a reason',
	],
	['WITH', `WITH b AS (SELECT 1) INSERT INTO \`__new_a\`${FAULT}`, 'name it with a reason'],
	['brackets', `INSERT INTO [__new_a]${FAULT}`, 'name it with a reason'],
	[
		'CREATE TABLE AS',
		'CREATE TABLE `__new_b` AS SELECT "id", "kind" FROM `a`;',
		'name it with a reason',
	],
];
for (const [name, statement, finding] of FORMS) {
	const { copies, errors } = checkMigrationCopies([
		{ name: '1.sql', sql: 'CREATE TABLE a (id integer);' },
		{
			name: '2.sql',
			sql: ['CREATE TABLE `__new_a` (id integer, kind text);', statement].join(BREAKPOINT),
		},
	]);
	assert(
		copies === 1 && errors.length === 1 && errors[0]?.includes(finding) === true,
		`${name}: ${String(copies)} copy step(s), ${errors.join('; ') || 'nothing found'}`,
	);
}
const again = checkMigrationCopies([
	{ name: '1.sql', sql: 'CREATE TABLE a (id integer, twice integer AS (id * 2));' },
	{
		name: '2.sql',
		sql: ['CREATE INDEX i ON a (id);', 'CREATE INDEX i ON a (id);'].join(BREAKPOINT),
	},
	{
		name: '3.sql',
		sql: [
			'CREATE TABLE `__new_a` (id integer, twice integer);',
			'INSERT INTO `__new_a`("id", "twice") SELECT "id", "twice" FROM `a`;',
		].join(BREAKPOINT),
	},
]);
assert(
	again.copies === 1 && again.errors.length === 0,
	`what the runner skips is skipped, and a computed column is one: ${again.errors.join('; ')}`,
);

const plain = checkMigrationCopies([{ name: '1.sql', sql: 'CREATE TABLE a (id integer);' }]);
assert(plain.copies === 0 && plain.errors.length === 0, 'migrations without a rebuild pass');
const later = checkMigrationCopies([
	{ name: '1.sql', sql: 'CREATE TABLE a (id integer);' },
	{ name: '2.sql', sql: 'ALTER TABLE a ADD COLUMN kind text;' },
	{
		name: '3.sql',
		sql: [
			'CREATE TABLE `__new_a` (id integer, kind text);',
			'INSERT INTO `__new_a`("id", "kind") SELECT "id", "kind" FROM `a`;',
		].join(BREAKPOINT),
	},
]);
assert(
	later.copies === 1 && later.errors.length === 0,
	`a column added by an earlier migration is there: ${later.errors.join('; ')}`,
);

/** The gate itself on a throwaway repository: its exit code, and nothing on this test's own output. */
function gate(files: Record<string, string>): number {
	const root = mkdtempSync(join(tmpdir(), 'migration-copies-'));
	const { error, log } = console;
	try {
		mkdirSync(join(root, 'backend/drizzle/meta'), { recursive: true });
		for (const [name, text] of Object.entries(files))
			writeFileSync(join(root, 'backend/drizzle', name), text);
		console.error = console.log = () => undefined;
		return runMigrationCopies(root);
	} finally {
		Object.assign(console, { error, log });
		rmSync(root, { force: true, recursive: true });
	}
}

const journal = (...tags: string[]): string =>
	JSON.stringify({ entries: tags.map((tag, idx) => ({ idx, tag })) });
const TABLE = 'CREATE TABLE a (id integer);';
const copy = (select: string): string =>
	[
		'CREATE TABLE `__new_a` (id integer, kind text);',
		`INSERT INTO \`__new_a\`("id", "kind") SELECT ${select} FROM \`a\`;`,
	].join(BREAKPOINT);
const wrong = {
	'1.sql': TABLE,
	'2.sql': copy('"id", "kind"'),
	'meta/_journal.json': journal('1', '2'),
};
const unread = { ...wrong, '2.sql': copy('"id", lower("id")') };
const reasons = (reason: string): string => JSON.stringify({ '2.sql': { a: reason } });
const RUNS: [name: string, files: Record<string, string>, code: number][] = [
	['a right repository', { ...wrong, '2.sql': copy('"id", NULL') }, 0],
	['a copied column that is new', wrong, 1],
	['a step without a reason', unread, 1],
	['a step with a reason', { ...unread, 'checked-copies.json': reasons('read by hand') }, 0],
	['an empty reason', { ...unread, 'checked-copies.json': reasons(' ') }, 2],
	['a journal without migrations', { 'meta/_journal.json': journal() }, 1],
	['no journal', { '1.sql': TABLE }, 2],
	['a file the journal names and nobody has', { 'meta/_journal.json': journal('1') }, 2],
];
for (const [name, files, code] of RUNS) {
	const got = gate(files);
	assert(got === code, `${name}: exit ${String(got)}, not ${String(code)}`);
}

if (failures.length > 0) {
	console.error('[FAIL] migration copies:');
	for (const failure of failures) console.error(` - ${failure}`);
	exit(1);
}
console.info(`[OK] Migration copy checks passed (${String(checks)} assertions).`);
