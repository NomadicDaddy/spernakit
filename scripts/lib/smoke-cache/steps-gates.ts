/**
 * Cache dependencies for the qc steps that check the gate itself: its conventions, its wiring, its
 * script targets and its runbook.
 *
 * Split from the project-invariant guards in `steps-checks.ts` to keep each map inside the 300-line
 * modularity gate; `dependencies.ts` merges them into the single map the cache consumes.
 */

import { COMMON_EXCLUDES } from './globs.ts';
import { type StepDependencies } from './types.ts';

export const GATE_STEP_DEPENDENCIES: Record<string, StepDependencies> = {
	'check:gate-conventions': {
		// Every gate's source is an input, including delivered gates under scripts/smokestack/.
		// A list naming only today's gates could miss a new task added to package.json.
		excludes: COMMON_EXCLUDES,
		globs: [
			'package.json',
			'scripts/**/*.ts',
			'scripts/gate-conventions-allowlist.json',
			'scripts/smokestack/docs/gate-conventions.md',
		],
	},
	'check:gates-wired': {
		excludes: COMMON_EXCLUDES,
		globs: [
			'package.json',
			'scripts/check-gates-wired.ts',
			'scripts/smoke.json',
			'scripts/smokestack/lib/smokestack/config.ts',
			'scripts/smokestack/smokestack.json',
		],
	},
	// Existence is the input here, not content: a glob set that loses a path rehashes, which is what
	// makes a deleted or renamed script invalidate the step.
	'check:script-targets': {
		excludes: COMMON_EXCLUDES,
		globs: [
			'*/package.json',
			'eslint.config.js',
			'package.json',
			'scripts/**/*.sh',
			'scripts/**/*.ts',
		],
	},
	'check:smoke-docs': {
		excludes: COMMON_EXCLUDES,
		globs: [
			'package.json',
			'scripts/lib/smoke-docs/app-steps.ts',
			'scripts/smoke.json',
			'scripts/smoke.md',
			'scripts/smokestack/lib/smokestack/config.ts',
			'scripts/smokestack/smokestack.json',
			'scripts/sync-smoke-docs.ts',
		],
	},
};
