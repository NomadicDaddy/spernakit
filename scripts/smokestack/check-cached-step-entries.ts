#!/usr/bin/env bun
/**
 * check-cached-step-entries.ts
 *
 * Every file a cached qc step runs is a file its cache keys. The cache follows the imports of a
 * step's declared inputs, so a step whose own script is a declared input has that script's whole
 * import closure keyed. A step whose script is not one has none of it keyed, and a change there
 * replays a pass recorded over the old code (room #89353, #89360). This gate finds those steps.
 *
 * Enforces: cached-step-entry-is-an-input -- a cached step's run files are keyed by its cache. No
 * assertion ID: smokestack has no assertion catalog.
 *
 * A step is resolved from its `run` through package.json, following each `bun run` chain to every
 * script file it names (lib/cached-step-entries/run-files.ts). A run file the cache does not key is
 * a finding, and so is a command that names a missing file or an undefined script, since its files
 * cannot then be known. A step that runs no repository file, such as `tsc` or `eslint`, and a step
 * whose inputs the cache cannot key, which therefore always runs, are listed and not failed.
 *
 * Run: bun run check:cached-step-entries [--root <dir>] [--config <smokestack.json>]
 * Exit: 0 pass or skip, 1 findings, 2 bad arguments or an unreadable config.
 *
 * smokestack owns this file and delivers it with `bun run shared-core:write`. Change it in
 * smokestack; every repository that takes it holds a byte-identical copy.
 */
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { cwd, env, exit } from 'node:process';
import { parseArgs } from 'node:util';

import { checkCachedStepEntries } from './lib/cached-step-entries/check.ts';
import { readScripts } from './lib/shared-core/targets.ts';
import { type Config, readConfig } from './lib/smokestack/config.ts';

const GATE = 'check:cached-step-entries';
const USAGE = `Usage: ${GATE} [--root <dir>] [--config <smokestack.json>]`;

export async function runCachedStepEntries(
	root = cwd(),
	configFile?: string,
	onSkip?: (reason: string) => void,
): Promise<number> {
	let config: Config;
	try {
		config = readConfig(root, readScripts(root), configFile);
	} catch (err) {
		console.error(`[FAIL] ${GATE}: ${err instanceof Error ? err.message : String(err)}`);
		return 2;
	}
	const { examined, findings, notChecked } = await checkCachedStepEntries(root, config);
	if (examined === 0) {
		const reason = 'no qc step that runs here has a cache block, so nothing can be replayed';
		console.log(`[SKIP] ${GATE}: ${reason}.`);
		onSkip?.(reason);
		return 0;
	}
	for (const { message, step } of notChecked) console.log(`  not checked: ${step}: ${message}`);
	const checked = examined - notChecked.length;
	if (findings.length > 0) {
		for (const { message, step } of findings) console.error(`- ${step}: ${message}`);
		console.error(
			'Add each file the step runs to its cache inputs, so the cache keys it and what it imports.',
		);
		console.log(
			`[FAIL] ${GATE}: ${findings.length} finding(s) across ${examined} cached steps examined.`,
		);
		return 1;
	}
	console.log(
		`[OK] ${GATE}: every run file is keyed (${examined} cached steps examined, ${checked} checked against their keys).`,
	);
	return 0;
}

/** A path option, resolved; undefined when it was not given. */
function pathOption(flag: string, value: string | undefined): string | undefined {
	if (value === undefined) return undefined;
	// parseArgs takes a following flag as the value, and resolve('') is the working directory.
	if (value.trim() === '' || value.startsWith('-')) throw new Error(`--${flag} requires a path.`);
	return resolve(value);
}

function parse(args: string[]): { config: string | undefined; root: string } {
	const { values } = parseArgs({
		args,
		options: { config: { type: 'string' }, root: { type: 'string' } },
		strict: true,
	});
	return {
		config: pathOption('config', values.config),
		root: pathOption('root', values.root) ?? cwd(),
	};
}

if (import.meta.main) {
	// The runner's skip report (gate-conventions.md): taken here, and kept from anything this starts.
	const skipReport = env['SMOKESTACK_SKIP_REPORT'];
	delete env['SMOKESTACK_SKIP_REPORT'];
	let options: { config: string | undefined; root: string };
	try {
		options = parse(Bun.argv.slice(2));
	} catch (err) {
		console.error(`[FAIL] ${GATE}: ${err instanceof Error ? err.message : String(err)}`);
		console.error(USAGE);
		exit(2);
	}
	exit(
		await runCachedStepEntries(options.root, options.config, (reason) => {
			if (skipReport !== undefined) writeFileSync(skipReport, `${reason}\n`);
		}),
	);
}
