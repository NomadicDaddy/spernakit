/**
 * The self-tests that start template gates as subprocesses, run as the runner runs them (Roger
 * R23 5Q-1 on E19). Each deliberately makes some gate skip in a fixture, so each must delete
 * SMOKESTACK_SKIP_REPORT before it starts anything: a gate it starts would otherwise write the
 * fixture's skip reason into the runner's report, and a passing self-test would read as skipped.
 * A derived app runs only the self-tests whose package script is not template-only.
 */
import { strict as assert } from 'node:assert';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { env } from 'node:process';

import { templateOnlyGuard } from './smoke/template-only.ts';

const SELF_TESTS = [
	'test-fleet-manifest-sync.ts',
	'test-override-ahead-expiry.ts',
	'test-override-deltas.ts',
	'test-scaffolded-hooks.ts',
	'test-smoke-steps.ts',
	'test-template-deletions.ts',
	'test-template-drift.ts',
	'test-template-feature-versions.ts',
	'test-template-features.ts',
];

/** `test-fleet-manifest-sync.ts` is the file behind the package script `test:fleet-manifest-sync`. */
function packageScriptOf(file: string): string {
	return file.replace(/^test-/, 'test:').replace(/\.ts$/, '');
}

/**
 * Runs each self-test the repository runs with a report path set; it must pass and leave no
 * report. Returns how many ran.
 */
export function expectSelfTestsDropReport(repo: string, parent: string): number {
	const { leftOut, runsHere } = templateOnlyGuard(repo);
	const selfTests = SELF_TESTS.filter((name) => runsHere(packageScriptOf(name)));
	if (leftOut.length > 0) {
		console.log(`Template-only self-tests left out in a derived app: ${leftOut.join(', ')}.`);
	}
	for (const name of selfTests) {
		const report = join(parent, `${name}.skip`);
		const proc = Bun.spawnSync(['bun', join(repo, 'scripts', name)], {
			cwd: repo,
			env: { ...env, SMOKESTACK_SKIP_REPORT: report },
			stderr: 'pipe',
			stdout: 'pipe',
		});
		assert.equal(
			proc.exitCode,
			0,
			`${name} passes under the runner: ${proc.stderr.toString()}`,
		);
		assert.ok(!existsSync(report), `${name}: no gate it starts writes the runner's report`);
	}
	return selfTests.length;
}
