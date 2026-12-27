/**
 * The part of test-runtime-cache-inputs.ts about scripts/smoke.json. A step that test lists belongs
 * to every app, so smoke.json may not mark it `templateOnly`, which tells an app to leave it out:
 * ten of eleven apps had left out test:gate-scripts that way.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { templateOnlyScripts } from './template-only.ts';

/** The listed steps that scripts/smoke.json at `dir` tells an app to leave out. */
function listedButTemplateOnly(dir: string, listed: string[]): string[] {
	const marked = templateOnlyScripts(dir);
	return listed.filter((name) => marked.has(name));
}

/**
 * Check the marks at `root`, and prove on a planted smoke.json that a wrong one is found.
 *
 * @param root - The repository root.
 * @param listed - The steps every app runs, without those that may carry the mark.
 * @param allowed - A step that may carry it, which the planted case must not report.
 * @returns What is wrong, one line each.
 */
export function listedStepFailures(root: string, listed: string[], allowed: string): string[] {
	const failures = listedButTemplateOnly(root, listed).map(
		(name) => `${name}: every app runs it, so scripts/smoke.json may not mark it templateOnly`,
	);
	const [planted = ''] = listed;
	const fixture = mkdtempSync(join(tmpdir(), 'runtime-cache-inputs-marks-'));
	try {
		const steps = [planted, allowed].map((name) => ({
			command: `bun run ${name}`,
			templateOnly: true,
		}));
		mkdirSync(join(fixture, 'scripts'));
		writeFileSync(
			join(fixture, 'scripts/smoke.json'),
			JSON.stringify({ modes: { qc: { steps } } }),
		);
		const found = listedButTemplateOnly(fixture, listed).join(', ');
		if (found !== planted) {
			failures.push(
				`a planted templateOnly mark on ${planted} must be found, got "${found}"`,
			);
		}
	} finally {
		rmSync(fixture, { force: true, recursive: true });
	}
	return failures;
}
