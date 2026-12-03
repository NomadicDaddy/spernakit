#!/usr/bin/env bun
/**
 * Regression test for the app-owned qc step list sync-smoke-docs writes into scripts/smoke.md,
 * run against throwaway fixtures (app-owned-smoke-steps criterion 6).
 */
import { strict as assert } from 'node:assert';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { APP_STEPS_HEADING } from './lib/smoke-docs/app-steps.ts';
import { runSmokeDocs } from './sync-smoke-docs.ts';

interface PlanStep {
	description?: string;
	onlyIn?: string;
	run: string[];
}

const RUNBOOK = [
	'# Smoke',
	'',
	'### 1. Dev',
	'',
	'Steps (in order):',
	'',
	'### 4. QC (typecheck, lint, format, build)',
	'',
	'Steps (in order):',
	'',
	'## Notes',
	'',
	'Prose after the lists stays.',
	'',
].join('\n');

const SMOKE = {
	modes: {
		dev: { steps: [{ command: 'bun run test:dev-listed', description: 'Dev-listed test' }] },
		qc: {
			steps: [
				{ command: 'bun run typecheck', description: 'Typecheck' },
				{
					command: 'bun run docker:build && bun run docker:image:build',
					description: 'Build both images',
				},
				{ command: 'bun run a b', description: 'A shell command with two words' },
			],
		},
	},
};

const fixtureParent = mkdtempSync(join(tmpdir(), 'smoke-docs-app-steps-'));
let fixtures = 0;

function writePlan(root: string, qc: PlanStep[]): void {
	const steps = qc.map((step) => ({
		cache: { uncacheable: 'fixture' },
		description: step.description ?? `Runs ${step.run.join(' ')}`,
		name: step.run.join('-'),
		...(step.onlyIn === undefined ? {} : { onlyIn: step.onlyIn }),
		run: step.run,
	}));
	const path = join(root, 'scripts', 'smokestack', 'smokestack.json');
	writeFileSync(path, JSON.stringify({ qc: { steps }, version: 1 }));
}

function fixture(qc: null | PlanStep[]): string {
	fixtures += 1;
	const root = join(fixtureParent, `case-${String(fixtures)}`);
	mkdirSync(join(root, 'scripts', 'smokestack'), { recursive: true });
	writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'app' }));
	writeFileSync(join(root, 'scripts', 'smoke.json'), JSON.stringify(SMOKE));
	writeFileSync(join(root, 'scripts', 'smoke.md'), RUNBOOK);
	if (qc !== null) writePlan(root, qc);
	return root;
}

function runbook(root: string): string {
	return readFileSync(join(root, 'scripts', 'smoke.md'), 'utf8');
}

/** The generated app-owned section, from its heading to the next markdown heading. */
function appSection(root: string): string {
	const text = runbook(root);
	const start = text.indexOf(APP_STEPS_HEADING);
	if (start === -1) return '';
	return text.slice(start, text.indexOf('\n## ', start));
}

async function rewrite(root: string): Promise<void> {
	assert.equal(await runSmokeDocs({ root }), 0, 'a rewrite succeeds');
}

async function checkCode(root: string): Promise<number> {
	return runSmokeDocs({ check: true, root });
}

try {
	// No plan, and a plan whose steps all match smoke.json: no heading, identical runbook.
	const bare = fixture(null);
	await rewrite(bare);
	const baseline = runbook(bare);
	assert.ok(!baseline.includes(APP_STEPS_HEADING), 'no plan writes no app-owned heading');
	assert.ok(baseline.includes('Prose after the lists stays.'), 'prose survives the rewrite');

	const matched = fixture([{ run: ['bun', 'run', 'typecheck'] }]);
	await rewrite(matched);
	assert.equal(runbook(matched), baseline, 'a step smoke.json lists adds nothing');

	// A step listed only under Dev still matches; onlyIn for another package is skipped here.
	const filtered = fixture([
		{ run: ['bun', 'run', 'test:dev-listed'] },
		{ onlyIn: 'other-package', run: ['bun', 'run', 'test:elsewhere'] },
	]);
	await rewrite(filtered);
	assert.equal(runbook(filtered), baseline, 'Dev-listed and other-package steps add nothing');

	// An app step: --check fails until the rewrite, which lists it, and then passes.
	const owned = fixture([
		{ run: ['bun', 'run', 'typecheck'] },
		{ description: 'Asset filter recovers.', run: ['bun', 'run', 'test:app-probe'] },
		{ onlyIn: 'app', run: ['bun', 'run', 'test:only-here'] },
	]);
	await rewrite(owned);
	writeFileSync(join(owned, 'scripts', 'smoke.md'), baseline);
	assert.equal(await checkCode(owned), 1, '--check fails while the app-owned list is missing');
	await rewrite(owned);
	assert.equal(
		appSection(owned),
		`${APP_STEPS_HEADING}\n\n1. \`bun run test:app-probe\`\n    - Asset filter recovers.\n2. \`bun run test:only-here\`\n    - Runs bun run test:only-here.\n`,
		'the app-owned list names each app step in plan order, numbered from 1',
	);
	assert.equal(await checkCode(owned), 0, '--check passes after the rewrite');
	assert.ok(runbook(owned).includes('Prose after the lists stays.'), 'prose survives');

	// Stale: a changed description fails --check.
	writePlan(owned, [{ description: 'Something else.', run: ['bun', 'run', 'test:app-probe'] }]);
	assert.equal(await checkCode(owned), 1, '--check fails on a stale app-owned list');

	// Removal: the list is spurious until the rewrite drops it, leaving the baseline.
	writePlan(owned, [{ run: ['bun', 'run', 'typecheck'] }]);
	assert.equal(await checkCode(owned), 1, '--check fails on a list with no app-owned step');
	await rewrite(owned);
	assert.equal(runbook(owned), baseline, 'removing the last app step empties the list');
	assert.equal(await checkCode(owned), 0, '--check passes once the list is gone');

	// Argument boundaries: a spaced argument and a literal && never match a shell command.
	const argv = fixture([
		{ run: ['bun', 'run', 'a b'] },
		{ run: ['bun', 'run', 'docker:build', '&&', 'bun', 'run', 'docker:image:build'] },
		{ run: ['bun', 'run', 'a', 'b'] },
	]);
	await rewrite(argv);
	const section = appSection(argv);
	assert.ok(section.includes('1. `bun run "a b"`'), 'a spaced argument is listed and quoted');
	assert.ok(
		section.includes('2. `bun run docker:build "&&" bun run docker:image:build`'),
		'tokens equal to a compound smoke.json command are listed with && quoted',
	);
	assert.ok(section.includes('3. `bun run a b`'), 'four plain arguments are not bun run <name>');
	assert.equal(await checkCode(argv), 0, '--check passes after the rewrite');

	// Rendering: / = @ + print bare, and an empty argument prints as "".
	const rendering = fixture([
		{ run: ['bun', 'scripts/probe.ts', '--mode=fast', '@scope/pkg', '+1'] },
		{ run: ['bun', 'run', 'test:empty', ''] },
	]);
	await rewrite(rendering);
	const rendered = appSection(rendering);
	assert.ok(
		rendered.includes('1. `bun scripts/probe.ts --mode=fast @scope/pkg +1`'),
		'arguments made of / = @ + print bare',
	);
	assert.ok(rendered.includes('2. `bun run test:empty ""`'), 'an empty argument prints as ""');

	// Markdown safety: a backtick in an argument, and a description with a line starting "## ".
	const unsafe = fixture([
		{ run: ['bun', 'run', 'a`b'] },
		{
			description: 'First line.\n## Not a heading\nlast line',
			run: ['bun', 'run', 'test:multi'],
		},
	]);
	await rewrite(unsafe);
	const written = runbook(unsafe);
	assert.ok(
		appSection(unsafe).includes('1. ``bun run "a`b"``'),
		'a backtick in an argument gets a fence one backtick longer',
	);
	assert.ok(
		appSection(unsafe).includes('    - First line. ## Not a heading last line.'),
		'a multiline description folds onto one line',
	);
	assert.ok(!/^## Not a heading/m.test(written), 'no description line becomes a heading');
	assert.equal(await checkCode(unsafe), 0, '--check passes after the rewrite');
	await rewrite(unsafe);
	assert.equal(runbook(unsafe), written, 'a second rewrite changes nothing');
	writePlan(unsafe, [{ run: ['bun', 'run', 'typecheck'] }]);
	await rewrite(unsafe);
	assert.equal(runbook(unsafe), baseline, 'removing both steps leaves no tail behind');
	assert.equal(await checkCode(unsafe), 0, '--check passes once the list is gone');

	console.log(`[OK] smoke-docs app-owned steps: ${String(fixtures)} fixtures passed.`);
} finally {
	rmSync(fixtureParent, { force: true, recursive: true });
}
