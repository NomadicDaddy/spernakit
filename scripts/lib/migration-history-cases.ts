/**
 * Cases 21 and 22 of scripts/test-migration-runner-safety.ts: the CLI runner when
 * data/migration-history.json cannot be written. Each case checks the warning too, which proves the
 * write really failed.
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

import {
	ADD_SQL,
	type ApplyModule,
	BASE_SQL,
	count,
	errorMessage,
	journalRows,
	loadCliCopy,
	tempRoot,
	writeMigrations,
} from './migration-safety-fixtures.ts';

type Assert = (condition: boolean, message: string) => void;

/** Run a migration batch and collect its error, if any, and its warnings. */
function runWarned(
	cli: ApplyModule,
	paths: Parameters<ApplyModule['runMigrations']>[0],
): { error: null | string; warnings: string[] } {
	const warnings: string[] = [];
	const realWarn = console.warn;
	console.warn = (...args: unknown[]) => void warnings.push(args.join(' '));
	try {
		return { error: errorMessage(() => cli.runMigrations(paths)), warnings };
	} finally {
		console.warn = realWarn;
	}
}

/** Both cases, on a runner copy whose history path is a directory, so every write to it fails. */
export async function historyCases(assert: Assert): Promise<void> {
	const root = tempRoot('cli-history');
	mkdirSync(join(root, 'data', 'migration-history.json'), { recursive: true });
	const cli = await loadCliCopy(root);

	// 21. A valid batch applies in full.
	const valid = writeMigrations(tempRoot('history-valid'), {
		'0001_base': BASE_SQL,
		'0002_add': ADD_SQL,
	});
	const applied = runWarned(cli, valid);
	assert(
		applied.error === null &&
			journalRows(valid.database).length === 2 &&
			count(
				valid.database,
				"SELECT COUNT(*) AS n FROM pragma_table_info('parent') WHERE name = 'name'",
			) === 1,
		`21: both migrations should apply, got ${applied.error}`,
	);
	assert(
		['0001_base', '0002_add'].every((tag) =>
			applied.warnings.some((w) => w.includes(tag) && w.includes('migration-history.json')),
		),
		`21: each unrecorded migration should warn, got ${applied.warnings.join(' | ')}`,
	);

	// 22. A failing migration keeps its own error and rolls back.
	const invalid = writeMigrations(tempRoot('history-invalid'), {
		'0001_base': `${BASE_SQL}\n--> statement-breakpoint\nINSERT INTO \`missing\` VALUES (1);`,
	});
	const failed = runWarned(cli, invalid);
	assert(
		failed.error?.includes('no such table: missing') === true,
		`22: the SQL error should be reported, got ${failed.error}`,
	);
	assert(
		journalRows(invalid.database).length === 0 &&
			count(
				invalid.database,
				"SELECT COUNT(*) AS n FROM sqlite_master WHERE name = 'parent'",
			) === 0,
		'22: the failed migration should be rolled back',
	);
	assert(
		failed.warnings.some((w) => w.includes('0001_base')),
		'22: the unrecorded failure should warn',
	);
}
