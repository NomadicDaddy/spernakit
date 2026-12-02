#!/usr/bin/env bun
/**
 * check-gate-conventions.ts
 *
 * The meta-gate. Statically enforces the decidable rules of gate-conventions.md (in docs/reference/
 * in smokestack, and in scripts/smokestack/docs/ where it is delivered) across every TypeScript
 * file a gate task runs, so that the conventions are a contract rather than a document nobody
 * reads. A gate task is one named `check*`, or one the allowlist's `gates` map declares with a
 * reason -- see `lib/gate/discover.ts` for why the naming convention alone was not the population.
 *
 * Enforces: ASSERT-050 (spernakit) / QUAL-006 (aidd) -- every gate follows the conventions in
 * gate-conventions.md (docs/reference/ in smokestack, scripts/smokestack/docs/ where delivered).
 *
 * Rule 7 (waiver forms) has no static form, and rule 5 (anti-vacuity) has one for half of itself:
 * whether a success line states a count is decidable, whether a run legitimately reached zero items
 * is not. Both remainders are reviewed during the phase-2 migration. Gates that do not conform yet
 * are named in `scripts/gate-conventions-allowlist.json` with a reason; that list can only shrink,
 * because a waiver whose rule has started passing is reported as a finding against the allowlist
 * itself.
 *
 * This file is its own first test case: it satisfies all eight rules, including the two nobody
 * checks, and is the shape every gate is migrating toward.
 *
 * Run: bun run check:gate-conventions [--root <dir>] [--json] [--list-waived]
 *
 * smokestack owns this file and delivers it with `bun run shared-core:write`. Change it in
 * smokestack; every repository that takes it holds a byte-identical copy.
 */
import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { exit } from 'node:process';
import { parseArgs } from 'node:util';

import { applyAllowlist, loadAllowlist } from './lib/gate/allowlist.ts';
import { discoverGates, staleDeclarations } from './lib/gate/discover.ts';
import { ASSERTION_ID, checkGate, skipUnreported } from './lib/gate/rules.ts';
import { findSkipPrinter } from './lib/gate/skip-reach.ts';
import { type Finding, type Gate, RULE_TITLES } from './lib/gate/types.ts';

const ALLOWLIST = 'scripts/gate-conventions-allowlist.json';
const ASSERTIONS = '.aidd/assertions.md';

export interface GateConventionsOptions {
	/** Emit the machine-readable envelope instead of the human report. */
	json?: boolean | undefined;
	/** Also print what the allowlist suppressed, so the remaining debt is visible. */
	listWaived?: boolean | undefined;
	root?: string | undefined;
}

export interface GateConventionsReport {
	/** Gate tasks the allowlist declares, of the population `examined` was drawn from. */
	declared: number;
	examined: number;
	findings: Finding[];
	gate: string;
	status: 'fail' | 'pass';
	/** GC5's skip half, warned and not failed for now: gates whose `[SKIP]` the runner can't see. */
	unreportedSkips: { path: string; printer: string }[];
	waived: Finding[];
}

/**
 * Assertion IDs declared by this repository, or an empty set when the catalog is unreadable.
 *
 * `.aidd/` is gitignored fleet-wide, so this file is absent in a fresh clone and in CI. That is not
 * a failure: without it, rule 6 still requires an `Enforces:` line and only stops verifying that a
 * cited ID resolves.
 */
export function readAssertionIds(root: string): Set<string> {
	const path = join(root, ASSERTIONS);
	if (!existsSync(path)) return new Set();
	const text = readFileSync(path, 'utf8');
	return new Set([...text.matchAll(ASSERTION_ID)].map((match) => match[0]));
}

/** Analyze the repository at `root` and return its report. Pure with respect to stdout. */
export async function collectGateConventions(root: string): Promise<GateConventionsReport> {
	const allowlist = await loadAllowlist(join(root, ALLOWLIST));
	const manifest = readFileSync(join(root, 'package.json'), 'utf8');
	const declared = Object.keys(allowlist.gates);
	const discovered = discoverGates(manifest, declared);
	const allPaths = new Set(discovered.map((entry) => entry.path));
	const assertionIds = readAssertionIds(root);

	const gates: Gate[] = [];
	for (const entry of discovered) {
		if (entry.path in allowlist.excluded) continue;
		const absolute = join(root, entry.path);
		if (!existsSync(absolute)) {
			throw new Error(
				`${entry.path} is run by ${entry.tasks.join(', ')} but does not exist. ` +
					'A task pointing at a missing file is a broken gate, not a convention finding.',
			);
		}
		gates.push({
			path: entry.path,
			skipPrinter: findSkipPrinter(root, entry.path),
			source: readFileSync(absolute, 'utf8'),
			tasks: entry.tasks,
		});
	}

	const raw = gates.flatMap((gate) => checkGate(gate, assertionIds));
	const applied = applyAllowlist(
		allowlist,
		gates,
		raw,
		allPaths,
		ALLOWLIST,
		staleDeclarations(manifest, declared),
	);

	return {
		declared: declared.length,
		examined: gates.length,
		findings: applied.surviving,
		gate: 'check:gate-conventions',
		// Rule 5 belongs to the result, not to one way of printing it: examining nothing fails here
		// too, so --json cannot report a pass the text output would refuse.
		status: applied.surviving.length === 0 && gates.length > 0 ? 'pass' : 'fail',
		unreportedSkips: gates
			.filter(skipUnreported)
			.map((gate) => ({ path: gate.path, printer: gate.skipPrinter ?? gate.path })),
		waived: applied.suppressed,
	};
}

function order(a: Finding, b: Finding): number {
	return a.path.localeCompare(b.path) || a.rule.localeCompare(b.rule) || a.line - b.line;
}

function describe(item: Finding): string {
	const where = item.line > 0 ? `${item.path}:${item.line}` : item.path;
	return `- ${where} [${item.rule} ${RULE_TITLES[item.rule]}] ${item.message}`;
}

/**
 * Run the gate. Returns the process exit code: 0 pass, 1 findings, 2 unexpected error.
 *
 * Rule 5 is enforced on this gate the way it will be enforced on every gate: a run that examined
 * zero gates fails rather than reporting a vacuous pass, and a run that passed says how many it
 * examined.
 */
/**
 * The repository this file is delivered into: the parent of the nearest `scripts` directory above
 * it. Not "one level up", so the answer holds whether the file sits in scripts/ or deeper. With no
 * such directory it refuses rather than answer the drive root, which would put the whole drive in
 * scope.
 */
function repositoryRoot(dir: string): string {
	let at = resolve(dir);
	while (basename(at) !== 'scripts') {
		if (dirname(at) === at) throw new Error(`no scripts directory above ${resolve(dir)}`);
		at = dirname(at);
	}
	return dirname(at);
}

/**
 * Where the repository at `root` holds the gate-conventions document, for the failure message to
 * name: beside the gates where smokestack delivers them, under docs/reference in smokestack itself.
 * A path that is not there would send a reader nowhere (Roger, reviewing a consumer), so when
 * neither is present the wording names both.
 */
export function conventionsDocument(root: string): string {
	for (const path of [
		'scripts/smokestack/docs/gate-conventions.md',
		'docs/reference/gate-conventions.md',
	])
		if (existsSync(join(root, path))) return path;
	return 'gate-conventions.md (scripts/smokestack/docs/ where delivered, docs/reference/ in smokestack)';
}

export async function runGateConventions(options: GateConventionsOptions = {}): Promise<number> {
	const root = resolve(options.root ?? repositoryRoot(import.meta.dir));
	let report: GateConventionsReport;
	try {
		report = await collectGateConventions(root);
	} catch (err) {
		console.error(`[FAIL] check:gate-conventions could not run: ${(err as Error).message}`);
		return 2;
	}

	if (options.json === true) {
		console.log(JSON.stringify(report, null, 2));
		return report.status === 'pass' ? 0 : 1;
	}

	if (report.examined === 0) {
		console.error(
			'[FAIL] check:gate-conventions examined no gates. Either package.json has no `check*` task ' +
				'and the allowlist declares none, or the allowlist excludes every file they reach; ' +
				'all of those are defects, not a pass.',
		);
		return 1;
	}

	// No status marker: `[SKIP]` means a whole run looked at nothing, and this run looked.
	if (options.listWaived === true && report.waived.length > 0) {
		console.error(`${report.waived.length} finding(s) waived by ${ALLOWLIST}:`);
		for (const item of [...report.waived].sort(order)) console.error(describe(item));
	}

	const unreported = report.unreportedSkips;
	if (unreported.length > 0) {
		console.error(
			`[WARN] GC5: ${unreported.length} gate(s) print a whole-run [SKIP] but never name ` +
				'SMOKESTACK_SKIP_REPORT, so the runner counts their skip as a pass. A warning until ' +
				'no gate in the fleet does, then a finding:',
		);
		for (const { path, printer } of unreported)
			console.error(`- ${path} (prints it in ${printer})`);
	}

	if (report.findings.length > 0) {
		console.error('[FAIL] Gate convention violations:');
		for (const item of [...report.findings].sort(order)) console.error(describe(item));
		console.error(`\nSee ${conventionsDocument(root)} for what each rule requires.`);
		console.log(
			`[FAIL] check:gate-conventions -- ${report.findings.length} violation(s) across ${report.examined} gates.`,
		);
		return 1;
	}

	console.log(
		`[OK] check:gate-conventions -- ${report.examined} gates examined, of which ` +
			`${report.declared} reached the population by declaration in ${ALLOWLIST} and the rest ` +
			`by the \`check*\` name; no unwaived violations, ${report.waived.length} waived.`,
	);
	return 0;
}

if (import.meta.main) {
	// `parseArgs` throws on an unknown flag, and an uncaught throw exits 1 -- the code rule 2
	// reserves for findings. A gate that reports "one violation" when it was actually mistyped is
	// the confusion rule 2 exists to end, so bad arguments are caught and mapped onto 2 here.
	let options: GateConventionsOptions;
	try {
		const { values } = parseArgs({
			args: Bun.argv.slice(2),
			options: {
				json: { type: 'boolean' },
				'list-waived': { type: 'boolean' },
				root: { type: 'string' },
			},
			strict: true,
		});
		options = { json: values.json, listWaived: values['list-waived'], root: values.root };
	} catch (err) {
		console.error(`[FAIL] check:gate-conventions: ${(err as Error).message}`);
		console.error('Usage: check:gate-conventions [--root <dir>] [--json] [--list-waived]');
		exit(2);
	}
	exit(await runGateConventions(options));
}
