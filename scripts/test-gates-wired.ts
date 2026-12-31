#!/usr/bin/env bun
/** Regression test for check:gates-wired, run against throwaway fixtures. */
import { strict as assert } from 'node:assert';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { runGatesWiredCheck } from './check-gates-wired.ts';

interface Excuse {
	reason?: string;
	script?: string;
}

const fixtureParent = mkdtempSync(join(tmpdir(), 'gates-wired-'));
let fixtures = 0;

function fixture(scripts: string[], commands: string[], excusedTests?: Excuse[]): string {
	fixtures += 1;
	const root = join(fixtureParent, `case-${String(fixtures)}`);
	mkdirSync(join(root, 'scripts'), { recursive: true });
	const scriptMap: Record<string, string> = { supertest: 'bun scripts/smoke.ts --mode qc' };
	for (const name of scripts) {
		const [script, command] = name.split('=');
		if (script !== undefined) scriptMap[script] = command ?? `bun scripts/${script}.ts`;
	}
	writeFileSync(join(root, 'package.json'), JSON.stringify({ scripts: scriptMap }));
	const steps = commands.map((command) => ({ command, description: command }));
	const smoke = { modes: { qc: { steps } }, ...(excusedTests ? { excusedTests } : {}) };
	writeFileSync(join(root, 'scripts', 'smoke.json'), JSON.stringify(smoke));
	return root;
}

interface PlanStep {
	name: string;
	onlyIn?: string;
	run: string[];
}

/**
 * A repository whose gate plan is scripts/smokestack/smokestack.json, with no smoke.json. Each plan
 * has the shape the runner accepts: a version, a cache block on every step, a real `lint` step, and
 * a fast list of qc step names whose one substitute, when given, runs `fastRun` in lint's place.
 */
function planFixture(scripts: string[], qc: PlanStep[], fastRun?: string[]): string {
	fixtures += 1;
	const root = join(fixtureParent, `case-${String(fixtures)}`);
	mkdirSync(join(root, 'scripts', 'smokestack'), { recursive: true });
	const names = ['lint', ...scripts];
	const scriptMap = Object.fromEntries(names.map((name) => [name, `bun scripts/${name}.ts`]));
	writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'app', scripts: scriptMap }));
	const steps = [own(['bun', 'run', 'lint']), ...qc].map((step) => ({
		cache: { uncacheable: 'fixture' },
		description: step.run.join(' '),
		...step,
	}));
	const replace = fastRun ? { replace: { lint: { name: 'lint:substitute', run: fastRun } } } : {};
	const plan = { fast: { steps: ['lint'], ...replace }, qc: { steps }, version: 1 };
	writeFileSync(join(root, 'scripts', 'smokestack', 'smokestack.json'), JSON.stringify(plan));
	return root;
}

function own(run: string[], onlyIn?: string): PlanStep {
	const name = run[2] ?? 'file-step';
	return onlyIn === undefined ? { name, run } : { name, onlyIn, run };
}

function findings(root: string): string {
	return runGatesWiredCheck(root).findings.join('\n');
}

try {
	const wired = runGatesWiredCheck(
		fixture(['test:a', 'test:b', 'lint'], ['bun run test:a', 'bun run test:b --mode dev']),
	);
	assert.equal(wired.code, 0, 'wired scripts pass, with or without trailing arguments');
	assert.equal(wired.examined, 2, 'only test:* scripts are examined');

	assert.match(
		findings(fixture(['test:a', 'test:b'], ['bun run test:a'])),
		/test:b is run by no step/,
		'an unwired script fails',
	);

	// The control that matters: a longer name must not wire its own prefix.
	assert.match(
		findings(
			fixture(['test:server', 'test:server-services'], ['bun run test:server-services']),
		),
		/test:server is run by no step/,
		'a prefix of a wired name is not wired',
	);

	assert.match(
		findings(fixture(['test:a'], ['bun scripts/test-a.ts'])),
		/test:a is run by no step/,
		'naming the file is not running the script',
	);

	// A mode counts when something starts it: the whole chain, a workflow or the commit hook.
	const byHand = { modes: { dev: { steps: [{ command: 'bun run test:a' }] } } };
	function modeFixture(files: Record<string, string>, supertest = 'bun run smoke:qc'): string {
		const root = fixture(['test:a'], []);
		const scripts = {
			'smoke:dev': 'bun scripts/smoke.ts --mode dev',
			'smoke:qc': 'bun scripts/smokestack/smokestack.ts',
			supertest,
			'test:a': 'bun scripts/test-a.ts',
		};
		const all = {
			'package.json': JSON.stringify({ scripts }),
			'scripts/smoke.json': JSON.stringify(byHand),
			...files,
		};
		for (const [path, text] of Object.entries(all)) {
			mkdirSync(dirname(join(root, path)), { recursive: true });
			writeFileSync(join(root, path), text);
		}
		return root;
	}
	const unwired = /test:a is run by no step/;
	assert.match(findings(modeFixture({})), unwired, 'a mode that only a person starts');
	assert.equal(findings(modeFixture({}, 'bun run smoke:dev')), '', 'a mode in the whole chain');
	const step = (run: string, on = 'push', off = 'true'): string =>
		findings(
			modeFixture({
				'.github/workflows/ci.yml': `on: ${on}\njobs:\n  a:\n    if: ${off}\n    steps:\n      - run: |\n          ${run}\n        # like \`bun run smoke:dev\`\n`,
			}),
		);
	for (const run of [
		'bun run smoke:dev',
		'CI=1 bun run smoke:dev -- --quiet',
		'cd app && bun run smoke:dev || exit 1',
		'if ! bun run smoke:dev; then exit 1; fi',
	]) {
		assert.equal(step(run), '', `a workflow runs it: ${run}`);
	}
	const run = 'bun run smoke:dev';
	assert.equal(step(run, '{ push: {}, workflow_dispatch: {} }'), '', 'push starts it, too');
	for (const on of ['workflow_dispatch', '[workflow_dispatch]', '{ workflow_dispatch: {} }']) {
		assert.match(step(run, on), unwired, `only a person starts it: ${on}`);
	}
	for (const off of ['false', '${{ false }}']) {
		assert.match(step(run, 'push', off), unwired, `the job is switched off: ${off}`);
	}
	const elsewhere = `on: push\nenv:\n  run: ${run}\ndefaults:\n  run: { shell: ${run} }\njobs:\n  a:\n    env: { run: ${run} }\n    steps:\n      - uses: x\n        with: { run: ${run} }\n`;
	assert.match(
		findings(modeFixture({ '.github/workflows/ci.yml': elsewhere })),
		unwired,
		'a field named run outside the steps is no command',
	);
	for (const run of [
		'true',
		'echo "bun run smoke:dev"',
		'echo bun run smoke:dev',
		"echo 'first && bun run smoke:dev'",
		'true # bun run smoke:dev',
		'bun run other # && bun run smoke:dev',
	]) {
		assert.match(step(run), unwired, `a workflow only names it: ${run}`);
	}
	const hook = 'scripts/smokestack/hooks/pre-commit';
	assert.equal(findings(modeFixture({ [hook]: 'bun run smoke:dev' })), '', 'the commit hook');

	const chain = 'test:both=bun scripts/test:part.ts && bun scripts/other.ts';
	assert.equal(
		runGatesWiredCheck(fixture(['test:part', chain], ['bun run test:both'])).code,
		0,
		'a script whose whole command a wired script chains is run',
	);
	assert.match(
		findings(fixture(['test:part', chain], [])),
		/test:part is run by no step/,
		'a chain from an unwired script wires nothing',
	);

	const excused = fixture(['test:live'], [], [{ reason: 'needs a device', script: 'test:live' }]);
	assert.equal(runGatesWiredCheck(excused).code, 0, 'an excuse with a reason passes');

	assert.match(
		findings(fixture(['test:live'], [], [{ script: 'test:live' }])),
		/excused without a reason/,
		'an excuse needs a reason',
	);
	assert.match(
		findings(fixture(['test:live'], [], [{ reason: '  ', script: 'test:live' }])),
		/excused without a reason/,
		'a blank reason is no reason',
	);
	assert.match(
		findings(fixture([], [], [{ reason: 'needs a device', script: 'test:gone' }])),
		/test:gone is excused but is not a script/,
		'an excuse for a script that no longer exists fails',
	);
	assert.match(
		findings(
			fixture(['test:a'], ['bun run test:a'], [{ reason: 'was slow', script: 'test:a' }]),
		),
		/test:a is excused but a smoke step runs it/,
		'an excuse for a wired script fails',
	);

	// App-owned steps: the repository's own Smokestack plan wires what its full gate runs.
	assert.equal(
		runGatesWiredCheck(planFixture(['test:app'], [own(['bun', 'run', 'test:app'])])).code,
		0,
		'a qc step in scripts/smokestack/smokestack.json wires its script, with no smoke.json',
	);
	assert.equal(
		runGatesWiredCheck(planFixture(['test:app'], [own(['bun', 'run', 'test:app'], 'app')]))
			.code,
		0,
		'a step limited to this repository runs here, so it wires',
	);
	assert.match(
		findings(planFixture(['test:app'], [own(['bun', 'run', 'test:app'], 'spernakit')])),
		/test:app is run by no step/,
		'a step limited to another repository is skipped here, so it wires nothing',
	);
	assert.match(
		findings(planFixture(['test:app'], [], ['bun', 'run', 'test:app'])),
		/test:app is run by no step/,
		'a fast substitute is not the full gate, so it wires nothing',
	);
	assert.match(
		findings(
			planFixture(
				['test:server', 'test:server-services'],
				[own(['bun', 'run', 'test:server-services'])],
			),
		),
		/test:server is run by no step/,
		'a prefix of a plan-wired name is not wired',
	);
	assert.match(
		findings(planFixture(['test:app'], [own(['bun', 'scripts/test-app.ts'])])),
		/test:app is run by no step/,
		'running the file is not running the script',
	);

	console.log('[OK] check:gates-wired regression test passed.');
} finally {
	rmSync(fixtureParent, { force: true, recursive: true });
}
