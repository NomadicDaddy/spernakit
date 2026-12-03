/**
 * The qc steps a repository's own Smokestack plan runs that `scripts/smoke.json` does not list.
 *
 * A derived app adds its own qc step to `scripts/smokestack/smokestack.json`, which it owns, rather
 * than to the template's `scripts/smoke.json` (app-owned-smoke-steps). The runbook is generated from
 * smoke.json, so without this list an app step would run in the gate and be missing from
 * `scripts/smoke.md`. sync-smoke-docs writes these steps under their own heading after the QC list.
 *
 * Dedupe against smoke.json is deliberately narrow. smoke.json commands are shell strings, while
 * the runner passes a step's `run` to one process as argv. Only a step that is exactly `bun run
 * <script>` with a plain script name means the same thing in both, so only that form matches. Any
 * other step is listed even when its arguments, joined by spaces, read like a smoke.json command:
 * `['bun', 'run', 'a', '&&', 'bun', 'run', 'b']` hands `&&` to bun as an argument, and `['bun',
 * 'a b']` is one argument, not two.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { skipReason } from '../../smokestack/lib/smokestack/config.ts';

export interface AppStep {
	command: string;
	description: string;
}

export const APP_STEPS_HEADING = 'App-owned steps (scripts/smokestack/smokestack.json):';

/** A script name that reads the same as a shell word and as an argv entry. */
const SCRIPT_NAME = /^[A-Za-z0-9:._-]+$/;

/** An argument that prints unquoted; every other one prints as a JSON string. */
const BARE_ARGUMENT = /^[A-Za-z0-9:._/=@+-]+$/;

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isTextList(value: unknown): value is string[] {
	return Array.isArray(value) && value.every((part) => typeof part === 'string');
}

/** The smoke.json command a step stands for, only when it is exactly `bun run <plain name>`. */
function simpleCommand(run: string[]): null | string {
	if (run.length !== 3) return null;
	const [program, verb, script] = run;
	if (program !== 'bun' || verb !== 'run' || script === undefined) return null;
	return SCRIPT_NAME.test(script) ? `bun run ${script}` : null;
}

/** A step's argv as one line that keeps every argument boundary visible. */
export function renderArgv(run: string[]): string {
	return run.map((part) => (BARE_ARGUMENT.test(part) ? part : JSON.stringify(part))).join(' ');
}

function readPackageName(root: string): null | string {
	const path = join(root, 'package.json');
	if (!existsSync(path)) return null;
	const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'));
	return isRecord(parsed) && typeof parsed.name === 'string' ? parsed.name : null;
}

/**
 * The qc steps in `root`'s Smokestack plan that run here and match no command in any smoke.json
 * mode, in plan order. A repository with no plan has none.
 */
export function appOwnedSteps(root: string, smokeCommands: ReadonlySet<string>): AppStep[] {
	const path = join(root, 'scripts', 'smokestack', 'smokestack.json');
	if (!existsSync(path)) return [];
	const plan: unknown = JSON.parse(readFileSync(path, 'utf8'));
	const qc = isRecord(plan) ? plan.qc : undefined;
	const steps = isRecord(qc) && Array.isArray(qc.steps) ? qc.steps : [];
	const packageName = readPackageName(root);
	const owned: AppStep[] = [];
	for (const step of steps) {
		if (!isRecord(step) || typeof step.name !== 'string' || !isTextList(step.run)) continue;
		const onlyIn = typeof step.onlyIn === 'string' ? step.onlyIn : null;
		const description = typeof step.description === 'string' ? step.description : '';
		const shape = {
			cache: null,
			description,
			heavy: false,
			name: step.name,
			onlyIn,
			run: step.run,
		};
		if (skipReason(shape, packageName) !== null) continue;
		const legacy = simpleCommand(step.run);
		if (legacy !== null && smokeCommands.has(legacy)) continue;
		owned.push({ command: renderArgv(step.run), description });
	}
	return owned;
}
