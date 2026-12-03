#!/usr/bin/env bun
/**
 * Keeps the step lists in scripts/smoke.md in sync with scripts/smoke.json.
 *
 *   bun scripts/sync-smoke-docs.ts           # rewrite the lists
 *   bun scripts/sync-smoke-docs.ts --check   # fail if they drifted
 *
 * smoke.md is the operator runbook for each mode. Generating the step lists prevents them from
 * diverging from smoke.json; `check-docs` validates links but not command sequences.
 *
 * Enforces: the step lists in `scripts/smoke.md` match `scripts/smoke.json`, and the QC section also
 * lists the repository's own qc steps from `scripts/smokestack/smokestack.json` that smoke.json does
 * not (lib/smoke-docs/app-steps.ts). No assertion ID -- ASSERT-041 governs that `smoke:qc` runs
 * every declared step, not that the runbook describes them.
 *
 * Only the numbered lists under each "Steps (in order):" heading, and the app-owned list after the
 * QC one, are generated; the prose around them is left alone. With no app-owned step there is no
 * app-owned heading either.
 */

import { join } from 'node:path';
import { cwd, exit } from 'node:process';
import { parseArgs } from 'node:util';

import { APP_STEPS_HEADING, appOwnedSteps } from './lib/smoke-docs/app-steps.ts';

interface SmokeStep {
	command: string;
	description: string;
}

interface SmokeConfig {
	modes: Record<string, { steps: SmokeStep[] }>;
}

/** smoke.md section heading -> smoke.json mode key. */
const SECTION_TO_MODE: Record<string, string> = {
	Dev: 'dev',
	'Docker Local': 'docker-local',
	'Docker Prod': 'docker-prod',
	Preview: 'preview',
	'QC (typecheck, lint, format, build)': 'qc',
	Reset: 'reset',
	Screenshots: 'screenshots',
};

/**
 * A Markdown code span for `text`: its fence is one backtick longer than the longest backtick run
 * inside, so a backtick in a command cannot close the span early (CommonMark 6.1).
 */
function codeSpan(text: string): string {
	const longestRun = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
	const fence = '`'.repeat(longestRun + 1);
	const pad = text.startsWith('`') || text.endsWith('`') ? ' ' : '';
	return `${fence}${pad}${text}${pad}${fence}`;
}

/**
 * The numbered list for `steps`. Each description is folded onto one line, so a description that
 * holds a line starting `## ` cannot become a heading the next rewrite stops at.
 */
function renderSteps(steps: SmokeStep[]): string {
	return steps
		.map((step, index) => {
			const ordinal = String(index + 1);
			const description = step.description.replace(/\s+/g, ' ').trim().replace(/\.$/, '');
			const nestedIndent = ' '.repeat(Math.max(4, ordinal.length + 2));
			return `${ordinal}. ${codeSpan(step.command)}\n${nestedIndent}- ${description}.`;
		})
		.join('\n');
}

function syncDocument(markdown: string, config: SmokeConfig, appSteps: SmokeStep[]): string {
	const lines = markdown.split('\n');
	const output: string[] = [];
	let currentMode: string | undefined;

	for (let index = 0; index < lines.length; index += 1) {
		const line = lines[index] ?? '';

		const heading = /^### \d+\.\s+(.*)$/.exec(line);
		if (heading) currentMode = SECTION_TO_MODE[heading[1]?.trim() ?? ''];

		output.push(line);
		if (line.trim() !== 'Steps (in order):' || currentMode === undefined) continue;

		const steps = config.modes[currentMode]?.steps;
		if (!steps) continue;

		// Consume the existing list (through to the next heading) and emit a generated one.
		let cursor = index + 1;
		while (cursor < lines.length && !/^#{2,3}\s/.test(lines[cursor] ?? '')) cursor += 1;

		output.push('', renderSteps(steps), '');
		if (currentMode === 'qc' && appSteps.length > 0) {
			output.push(APP_STEPS_HEADING, '', renderSteps(appSteps), '');
		}
		index = cursor - 1;
	}

	return output.join('\n').replace(/\n{3,}/g, '\n\n');
}

export async function runSmokeDocs(
	options: { check?: boolean; root?: string } = {},
): Promise<number> {
	const root = options.root ?? cwd();

	const config = (await Bun.file(join(root, 'scripts/smoke.json')).json()) as SmokeConfig;
	const markdown = await Bun.file(join(root, 'scripts/smoke.md')).text();
	const smokeCommands = new Set(
		Object.values(config.modes).flatMap((mode) => mode.steps.map((step) => step.command)),
	);
	const synced = syncDocument(markdown, config, appOwnedSteps(root, smokeCommands));

	if (options.check !== true) {
		await Bun.write(join(root, 'scripts/smoke.md'), synced);
		console.log('[OK] wrote scripts/smoke.md');
		return 0;
	}

	if (synced !== markdown) {
		console.error(
			'scripts/smoke.md is out of sync with scripts/smoke.json or scripts/smokestack/smokestack.json.',
		);
		console.error(
			'The runbook describes steps the runner does not run, or omits ones it does.',
		);
		console.error('Run `bun run smoke:docs` and commit the result.');
		console.error('[FAIL] scripts/smoke.md does not match its step lists.');
		return 1;
	}

	console.log('[OK] scripts/smoke.md matches scripts/smoke.json and the app-owned qc steps.');
	return 0;
}

if (import.meta.main) {
	// A mistyped flag has to exit 2, not 1: `--chek` silently rewriting the runbook is the failure
	// this parser exists to stop, and reporting it as "one finding" would read as real drift.
	let check = false;
	try {
		const { values } = parseArgs({
			args: Bun.argv.slice(2),
			options: { check: { type: 'boolean' } },
			strict: true,
		});
		check = values.check === true;
	} catch (err) {
		console.error(`[FAIL] sync-smoke-docs: ${(err as Error).message}`);
		console.error('Usage: sync-smoke-docs [--check]');
		exit(2);
	}
	exit(await runSmokeDocs({ check }));
}
