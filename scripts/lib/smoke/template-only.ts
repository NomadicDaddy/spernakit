/**
 * The package scripts that only spernakit runs: every `bun run <script>` step marked `templateOnly`
 * in a repository's scripts/smoke.json, in any mode. A derived app carries the template's
 * smoke.json, flags included, but withholds those scripts and their files (a drift-only copy is
 * never refreshed by an upgrade), so a test that exercises one there fails for a reason that is not
 * the app's.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { Step } from './run-step.ts';

import { isSpernakitItself } from '../template/repo.ts';

interface SmokeConfig {
	modes: Record<string, { steps: Step[] }>;
}

/** Template-only package script names, such as `check:fleet-manifest`, read from smoke.json. */
export function templateOnlyScripts(repoRoot: string): Set<string> {
	const config = JSON.parse(
		readFileSync(join(repoRoot, 'scripts', 'smoke.json'), 'utf8'),
	) as SmokeConfig;
	const names = new Set<string>();
	for (const mode of Object.values(config.modes)) {
		for (const step of mode.steps) {
			const script = /^bun run (\S+)$/.exec(step.command)?.[1];
			if (step.templateOnly === true && script !== undefined) names.add(script);
		}
	}
	return names;
}

interface TemplateOnlyGuard {
	/** The template-only scripts `runsHere` has turned away so far, in order. */
	leftOut: string[];
	/** False, and noted in `leftOut`, for a template-only script when the repo is a derived app. */
	runsHere: (script: string) => boolean;
}

/** Leaves nothing out in spernakit itself, and every template-only script in a derived app. */
export function templateOnlyGuard(repoRoot: string): TemplateOnlyGuard {
	const skipped = isSpernakitItself(repoRoot) ? new Set<string>() : templateOnlyScripts(repoRoot);
	const leftOut: string[] = [];
	function runsHere(script: string): boolean {
		if (!skipped.has(script)) return true;
		leftOut.push(script);
		return false;
	}
	return { leftOut, runsHere };
}
