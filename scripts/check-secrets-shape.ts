#!/usr/bin/env bun
/**
 * Secrets File Shape Check
 *
 * Enforces: a secrets file and its `.example` companion declare the same keys, so the example
 * cannot advertise a shape the live file does not have. No assertion ID -- ASSERT-035 governs which
 * keys may be read from the environment, not whether the two files agree on their shape.
 *
 * Guards against shape drift between `config/{slug}.secrets.json` and its
 * companion `config/{slug}.secrets.json.example`. In one derived app the two
 * files drifted silently — the example advertised one provider key while the
 * live file actually used another, and `github.token` was in the example but
 * missing from the live file. Nothing caught it because these files are
 * freeform JSON with no schema behind them.
 *
 * This check is advisory: apps that don't use the split-secrets pattern
 * (most of them — see STACK.md "Secrets file pattern") have neither file,
 * and the check is a no-op. When only one file exists, the check still
 * passes, because either can legitimately exist alone (example-only for
 * apps where the operator hasn't populated their secrets yet, live-only
 * when the example was never committed).
 *
 * That no-op is the template's own state — spernakit's `config/` holds no `*.secrets.json` at all —
 * so it prints `[SKIP]` with the reason rather than `[OK]`, per rule 5 of
 * `docs/reference/gate-conventions.md`. It printed `[OK]` for its whole life, which is
 * indistinguishable from a clean comparison of twenty pairs, in the one repository where the
 * distinction is always "looked at nothing". A gate whose subject lives in the derived apps rather
 * than in the template has to say so on every run, or nobody notices when it stops finding them.
 *
 * When BOTH files exist, the check compares the nested key structure and
 * fails on mismatches — the only contract these two files must uphold.
 *
 * Usage:
 *   bun scripts/check-secrets-shape.ts
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { env, exit } from 'node:process';

import { projectRoot } from '../backend/src/config/configUtils.ts';
import { skipReportWriter, type SkipReportWriter } from './lib/skip-report.ts';

interface SecretsPair {
	examplePath: string;
	livePath: string;
	slug: string;
}

function collectNestedKeys(value: unknown, prefix = ''): string[] {
	if (value === null || typeof value !== 'object' || Array.isArray(value)) return [];
	const keys: string[] = [];
	for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
		const path = prefix ? `${prefix}.${k}` : k;
		keys.push(path);
		keys.push(...collectNestedKeys(v, path));
	}
	return keys;
}

function findSecretsPairs(root: string): SecretsPair[] {
	const configDir = join(root, 'config');
	if (!existsSync(configDir)) return [];

	const pairs: SecretsPair[] = [];
	const seen = new Set<string>();

	for (const entry of readdirSync(configDir)) {
		const match = /^(.+?)\.secrets\.json(\.example)?$/.exec(entry);
		if (!match) continue;
		const slug = match[1];
		if (!slug || seen.has(slug)) continue;
		seen.add(slug);
		pairs.push({
			examplePath: join(configDir, `${slug}.secrets.json.example`),
			livePath: join(configDir, `${slug}.secrets.json`),
			slug,
		});
	}

	return pairs;
}

function loadJson(path: string): unknown {
	try {
		return JSON.parse(readFileSync(path, 'utf8'));
	} catch (err) {
		throw new Error(
			`Failed to parse ${path}: ${err instanceof Error ? err.message : String(err)}`,
			{ cause: err },
		);
	}
}

interface CheckResult {
	extraInExample: string[];
	extraInLive: string[];
	message: string;
	slug: string;
	status: 'fail' | 'pass' | 'skip';
}

function checkPair(pair: SecretsPair): CheckResult {
	const liveExists = existsSync(pair.livePath);
	const exampleExists = existsSync(pair.examplePath);

	if (!liveExists && !exampleExists) {
		return {
			extraInExample: [],
			extraInLive: [],
			message: 'neither file present',
			slug: pair.slug,
			status: 'skip',
		};
	}
	if (!liveExists || !exampleExists) {
		return {
			extraInExample: [],
			extraInLive: [],
			message: liveExists
				? 'live file present, example missing (operators cannot discover secret keys)'
				: 'example present, live file not yet populated',
			slug: pair.slug,
			status: 'skip',
		};
	}

	const live = loadJson(pair.livePath);
	const example = loadJson(pair.examplePath);

	const liveKeys = new Set(collectNestedKeys(live));
	const exampleKeys = new Set(collectNestedKeys(example));

	const extraInLive = [...liveKeys].filter((k) => !exampleKeys.has(k)).sort();
	const extraInExample = [...exampleKeys].filter((k) => !liveKeys.has(k)).sort();

	const drift = extraInLive.length + extraInExample.length;
	return {
		extraInExample,
		extraInLive,
		message: drift === 0 ? 'shape matches' : `${drift} key(s) diverge`,
		slug: pair.slug,
		status: drift === 0 ? 'pass' : 'fail',
	};
}

/** `onSkip` is told why when no shape was compared; only the entry below passes it. */
export function runSecretsShape(root: string = projectRoot, onSkip?: SkipReportWriter): number {
	const pairs = findSecretsPairs(root);

	if (pairs.length === 0) {
		const reason =
			'No config/*.secrets.json files — this repository does not use the ' +
			'split-secrets pattern, so there is no pair to compare.';
		console.log(`[SKIP] ${reason}`);
		onSkip?.(reason);
		return 0;
	}

	const results = pairs.map(checkPair);
	const failures = results.filter((r) => r.status === 'fail');
	const compared = results.filter((r) => r.status !== 'skip').length;

	for (const r of results) {
		const tag = r.status === 'fail' ? 'FAIL' : r.status === 'skip' ? 'SKIP' : 'OK  ';
		console.log(`[${tag}] ${r.slug}.secrets.json — ${r.message}`);
		if (r.extraInLive.length > 0) {
			console.log(
				`       keys in live but missing from .example: ${r.extraInLive.join(', ')}`,
			);
		}
		if (r.extraInExample.length > 0) {
			console.log(
				`       keys in .example but missing from live: ${r.extraInExample.join(', ')}`,
			);
		}
	}

	if (failures.length > 0) {
		console.log(
			'\nFix: make the two files have matching nested key structure. ' +
				'Values can (and should) differ — the example holds placeholders and ' +
				'the live file holds real secrets — but the keys must match so ' +
				'operators can discover every secret path from the example alone.',
		);
		return 1;
	}

	// Pairs found but nothing comparable is its own zero, and a legitimate one: either file can
	// exist alone. It gets its own line for the same reason the case above does — the per-pair
	// `[SKIP]` lines say which pairs, and this says that none of them were actually compared.
	if (compared === 0) {
		const reason = `${pairs.length} secrets file(s) found, none with both halves present — no shape compared.`;
		console.log(`\n[SKIP] ${reason}`);
		onSkip?.(reason);
		return 0;
	}

	console.log(`\n[OK] ${compared} of ${pairs.length} secrets pair(s) compared, shapes match.`);
	return 0;
}

if (import.meta.main) {
	// The runner's skip report (gate-conventions.md): taken here, and kept from anything this starts.
	const reportSkip = skipReportWriter(env['SMOKESTACK_SKIP_REPORT']);
	delete env['SMOKESTACK_SKIP_REPORT'];
	exit(runSecretsShape(undefined, reportSkip));
}
