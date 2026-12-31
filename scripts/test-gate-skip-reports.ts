#!/usr/bin/env bun
/**
 * Regression test for the template gates' skip reports (remediation record
 * template-gates-report-their-skips-to-the-runner, criteria 2 to 4).
 *
 * Each gate that can skip a whole run is forced to skip in a throwaway fixture and run twice: by
 * hand, and with SMOKESTACK_SKIP_REPORT set as the runner sets it. Both runs print the same lines
 * and exit the same; only the second writes the reason, as one line, and the runner's own
 * classifier reads it as a skip, or as a failure under `onSkip: "fail"`. A run that examines items,
 * or a skip turned into a failure by DRIFT_REQUIRED or TEMPLATE_FEATURES_REQUIRED, writes nothing.
 * In a derived app, the cases for gates whose smoke step is templateOnly are left out and named:
 * the app withholds those gates, and its drift-only copies of their files are never refreshed.
 */
import { strict as assert } from 'node:assert';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { env } from 'node:process';

import { fillFixture, gateFiles } from './lib/gate-fixture.ts';
import { expectSelfTestsDropReport } from './lib/skip-report-self-tests.ts';
import { skipReportWriter } from './lib/skip-report.ts';
import { templateOnlyGuard } from './lib/smoke/template-only.ts';
import { classifyExit0 } from './smokestack/lib/smokestack/skip-report.ts';

const VARIABLE = 'SMOKESTACK_SKIP_REPORT';
// This test is itself a step: the runner's path for it must never reach a gate it starts.
delete env[VARIABLE];

const REPO = resolve(import.meta.dir, '..');
const parent = mkdtempSync(join(tmpdir(), 'gate-skip-reports-'));
let count = 0;

interface Run {
	code: number;
	stderr: string;
	stdout: string;
}

interface Gate {
	args?: string[];
	cwd: string;
	env?: Record<string, string>;
	script: string;
}

/** A fresh folder holding `files` (relative path to content) and copies of `copies` from `from`. */
function fixture(files: Record<string, string> = {}, copies: string[] = [], from = REPO): string {
	count += 1;
	const root = join(parent, `case-${String(count)}`);
	fillFixture(root, files, copies, from);
	return root;
}

function run(gate: Gate, report?: string): Run {
	const childEnv: Record<string, string | undefined> = { ...env, ...gate.env };
	if (report !== undefined) childEnv[VARIABLE] = report;
	const proc = Bun.spawnSync(['bun', gate.script, ...(gate.args ?? [])], {
		cwd: gate.cwd,
		env: childEnv,
		stderr: 'pipe',
		stdout: 'pipe',
	});
	return {
		code: proc.exitCode ?? 1,
		stderr: proc.stderr.toString(),
		stdout: proc.stdout.toString(),
	};
}

/** Runs `gate` by hand and under a report path; both runs must print and exit alike. */
function both(label: string, gate: Gate): { report: string; underRunner: Run } {
	count += 1;
	const report = join(parent, `${String(count)}.skip`);
	const byHand = run(gate);
	const underRunner = run(gate, report);
	assert.equal(underRunner.code, byHand.code, `${label}: the same exit code with the variable`);
	assert.equal(underRunner.stdout, byHand.stdout, `${label}: the same output with the variable`);
	assert.equal(underRunner.stderr, byHand.stderr, `${label}: the same errors with the variable`);
	return { report, underRunner };
}

/**
 * `printed` is the text the gate's own `[SKIP]` line carries: the reason itself, except for
 * check-deps, whose whole-run reason sums up the per-workspace lines it prints unchanged.
 */
function expectSkip(
	label: string,
	gate: Gate,
	reason: string,
	onSkip: 'fail' | 'skip',
	printed = reason,
): void {
	const { report, underRunner } = both(label, gate);
	assert.equal(underRunner.code, 0, `${label}: a skip exits 0`);
	assert.ok(underRunner.stdout.includes(`[SKIP] `), `${label}: it still prints its [SKIP] line`);
	assert.ok(underRunner.stdout.includes(printed), `${label}: the [SKIP] line says why`);
	assert.equal(readFileSync(report, 'utf8'), `${reason}\n`, `${label}: the reason, one line`);
	const verdict = classifyExit0(report, onSkip);
	if (onSkip === 'skip') assert.deepEqual(verdict, { kind: 'skipped', reason }, label);
	else assert.equal(verdict.kind, 'fail', `${label}: onSkip "fail" fails the step`);
}

function expectNoReport(label: string, gate: Gate, code: number): void {
	const { report, underRunner } = both(label, gate);
	assert.equal(underRunner.code, code, `${label}: exits ${String(code)}`);
	assert.ok(!existsSync(report), `${label}: writes no skip report`);
	assert.deepEqual(classifyExit0(report, 'skip'), { kind: 'pass' }, `${label}: no report`);
}

const SPERNAKIT = { 'package.json': JSON.stringify({ name: 'spernakit' }) };
const APP = { 'package.json': JSON.stringify({ name: 'app' }) };
const script = (name: string): string => join(REPO, 'scripts', name);
const { leftOut, runsHere } = templateOnlyGuard(REPO);

try {
	// The writer: one line at the runner's path, and nothing at all when there is no path.
	const direct = join(parent, 'direct.skip');
	skipReportWriter(direct)('a reason');
	assert.equal(readFileSync(direct, 'utf8'), 'a reason\n', 'the writer writes one line');
	skipReportWriter(undefined)('ignored');
	assert.equal(readFileSync(direct, 'utf8'), 'a reason\n', 'without a path it writes nothing');

	const empty = fixture();
	if (runsHere('check:fleet-manifest')) {
		expectSkip(
			'check:fleet-manifest',
			{ cwd: empty, script: script('check-fleet-manifest.ts') },
			'check:fleet-manifest -- no spernakit.psd1 present, so nothing to verify.',
			'skip',
		);
	}
	expectSkip(
		'check:aidd-format',
		{ cwd: empty, script: script('check-aidd-format.ts') },
		`no .aidd/ directory in ${empty.replaceAll('\\', '/')}.`,
		'skip',
	);
	expectSkip(
		'check:feature-id-directory',
		{
			args: ['--project-dir', empty],
			cwd: empty,
			script: script('check-feature-id-directory.ts'),
		},
		'.aidd/features/ is absent; there is no feature metadata to grade.',
		'skip',
	);
	if (runsHere('check:template-feature-versions')) {
		expectSkip(
			'check:template-feature-versions',
			{
				args: ['--project-dir', fixture(APP)],
				cwd: empty,
				script: script('check-template-feature-versions.ts'),
			},
			'package.json name is "app", not "spernakit"; app-owned features may omit spernakit_version.',
			'skip',
		);
	}

	// check-deps and check-secrets-shape find their files beside the script, so each runs a copy.
	const noDeps = JSON.stringify({ name: 'x' });
	const deps = fixture(
		{
			'backend/package.json': noDeps,
			'frontend/package.json': noDeps,
			'package.json': noDeps,
			'shared/package.json': noDeps,
		},
		gateFiles('scripts/check-deps.ts', REPO),
	);
	expectSkip(
		'check-deps',
		{ cwd: deps, script: join(deps, 'scripts', 'check-deps.ts') },
		'none of 4 workspace(s) declares a dependency; nothing to pin.',
		'fail',
		'shared: declares no dependencies; nothing to pin.',
	);
	expectNoReport(
		'check-deps on this repository',
		{ cwd: REPO, script: script('check-deps.ts') },
		0,
	);

	const secretsGate = 'scripts/check-secrets-shape.ts';
	const secretsFiles = gateFiles(secretsGate, REPO);
	const secrets = (files: Record<string, string>, copies = secretsFiles, from = REPO): Gate => {
		const root = fixture(files, copies, from);
		return { cwd: root, script: join(root, secretsGate) };
	};
	const noSecrets =
		'No config/*.secrets.json files — this repository does not use the split-secrets pattern, so there is no pair to compare.';
	expectSkip('check:secrets-shape with no secrets files', secrets({}), noSecrets, 'skip');

	// An app's configUtils.ts may import a module of its own. The gate loads only with that module.
	const appRepo = fixture({ 'backend/src/config/appModule.ts': 'export {};\n' }, secretsFiles);
	const configUtils = join(appRepo, 'backend', 'src', 'config', 'configUtils.ts');
	const appConfig = `import './appModule.ts';\n${readFileSync(configUtils, 'utf8')}`;
	writeFileSync(configUtils, appConfig);
	expectSkip(
		'check:secrets-shape where configUtils.ts imports an app module',
		secrets({}, gateFiles(secretsGate, appRepo), appRepo),
		noSecrets,
		'skip',
	);
	expectNoReport(
		'check:secrets-shape without the imported app module',
		secrets({}, secretsFiles, appRepo),
		1,
	);

	expectSkip(
		'check:secrets-shape with half a pair',
		secrets({ 'config/app.secrets.json.example': '{"a":""}' }),
		'1 secrets file(s) found, none with both halves present — no shape compared.',
		'skip',
	);
	const pair = {
		'config/app.secrets.json': '{"a":"x"}',
		'config/app.secrets.json.example': '{"a":""}',
	};
	expectNoReport('check:secrets-shape with a pair', secrets(pair), 0);

	const itself = fixture(SPERNAKIT);
	const app = fixture(APP);
	const noVersion = 'could not determine spernakit_version';
	expectSkip(
		'check:override-deltas in spernakit',
		{
			args: ['--target-version', '9.9.9'],
			cwd: itself,
			script: script('check-override-deltas.ts'),
		},
		'Override delta report is not applicable to spernakit itself.',
		'skip',
	);
	for (const [name, file, itselfReason] of [
		[
			'check:smoke-steps',
			'check-smoke-steps.ts',
			'Smoke step comparison is not applicable to spernakit itself.',
		],
		[
			'check:drift',
			'check-template-drift.ts',
			'Template drift check is not applicable to spernakit itself.',
		],
	] as const) {
		expectSkip(
			`${name} in spernakit`,
			{ cwd: itself, script: script(file) },
			itselfReason,
			'skip',
		);
		expectSkip(`${name} in an app`, { cwd: app, script: script(file) }, noVersion, 'skip');
		const required = { cwd: app, env: { DRIFT_REQUIRED: '1' }, script: script(file) };
		expectNoReport(`${name} under DRIFT_REQUIRED=1`, required, 1);
	}

	const sync = script('sync-template-features.ts');
	expectSkip(
		'check:template-features in spernakit',
		{ args: ['--check'], cwd: itself, script: sync },
		'Template feature sync is not applicable to spernakit itself.',
		'skip',
	);
	const noFeatures = 'the application has no .aidd/features/ directory to check';
	expectSkip(
		'check:template-features in an app',
		{ args: ['--check'], cwd: app, script: sync },
		noFeatures,
		'skip',
	);
	const syncRequired = { TEMPLATE_FEATURES_REQUIRED: '1' };
	expectNoReport(
		'check:template-features under TEMPLATE_FEATURES_REQUIRED=1',
		{ args: ['--check'], cwd: app, env: syncRequired, script: sync },
		1,
	);

	// check-image-licenses never skips a whole run, so it never writes; a bad argument shows it.
	expectNoReport(
		'check:image-licenses',
		{ args: ['--bogus'], cwd: empty, script: script('check-image-licenses.ts') },
		2,
	);

	// The self-tests that start these gates in skipping fixtures keep the report from them.
	count += expectSelfTestsDropReport(REPO, parent);

	if (leftOut.length > 0) {
		console.log(`Template-only gates left out in a derived app: ${leftOut.join(', ')}.`);
	}
	console.log(`[OK] gate skip reports: ${String(count)} fixtures and runs checked.`);
} finally {
	rmSync(parent, { force: true, recursive: true });
}
