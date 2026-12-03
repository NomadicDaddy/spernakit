/**
 * The self-test's absent-corpus tier: an app with no `.aidd/features/` directory at all.
 *
 * Every derived app gitignores `.aidd/`, so a fresh gate worktree has no records. The read-only gate
 * must skip there instead of planning the whole template corpus as added, yet an explicit write-mode
 * pull must still create the corpus, because that is how an app init could not seed gets one. An
 * empty folder is a real app with nothing synced and must still fail.
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

import { assert } from './assert.ts';
import { DURABLE_DIRS } from './fixture-corpus.ts';
import { readText, removePath, runSync } from './fixture.ts';

const FEATURES = '.aidd/features';

export function expectAbsentCorpus(templateRoot: string, appRoot: string): void {
	removePath(appRoot, FEATURES);

	let run = runSync(appRoot, ['--template', templateRoot, '--check']);
	assert(
		run.exitCode === 0 && run.text.includes('[SKIP]') && run.text.includes('.aidd/features/'),
		`The read-only gate must skip an app with no feature directory:\n${run.text}`,
	);
	run = runSync(appRoot, ['--template', templateRoot, '--check'], {
		TEMPLATE_FEATURES_REQUIRED: '1',
	});
	assert(
		run.exitCode === 1 && run.text.includes('TEMPLATE_FEATURES_REQUIRED=1'),
		`A fleet run must turn the absent-directory skip into a failure:\n${run.text}`,
	);

	mkdirSync(join(appRoot, FEATURES), { recursive: true });
	run = runSync(appRoot, ['--template', templateRoot, '--check']);
	assert(
		run.exitCode === 1 && !run.text.includes('[SKIP]'),
		`An empty feature directory is drift, not an absent corpus:\n${run.text}`,
	);

	removePath(appRoot, FEATURES);
	run = runSync(appRoot, ['--template', templateRoot]);
	assert(run.exitCode === 0, `A write-mode pull must bootstrap an absent corpus:\n${run.text}`);
	const missing = DURABLE_DIRS.filter(
		(dirName) => readText(appRoot, `${FEATURES}/${dirName}/feature.json`) === null,
	);
	assert(
		missing.length === 0,
		`The bootstrap must write every durable record; missing: ${missing.join(', ')}`,
	);
}
