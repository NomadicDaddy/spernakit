#!/usr/bin/env bun
/**
 * report-advisories.ts
 *
 * Report-only advisory audit (Phillip, option (b), #86758; record
 * remediation-20261206-check-deps-runs-no-advisory-audit). Runs `bun audit --json` and lists each
 * advisory with its package, the version bun.lock holds, the path from a workspace's direct
 * dependency, and the first fixed version. It never fails the gate: advisories are read here and
 * decided at release (release-readiness D1), and an advisory reached only through development
 * tooling is accepted by the fleet rule. It is named `report:` rather than `check:` because it
 * returns no verdict.
 *
 * Exit codes: 0 always, after a report or a skip; 2 only for bad arguments. When the audit cannot
 * run (no network, or output that is not the JSON report), the run looked at nothing, so it prints
 * `[SKIP]` and tells the runner through `SMOKESTACK_SKIP_REPORT`.
 *
 * Run: bun run report:advisories
 */
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { env, exit } from 'node:process';
import { parseArgs } from 'node:util';

import { type AuditReport, buildReport, formatLine } from './lib/advisories.ts';
import { skipReportWriter, type SkipReportWriter } from './lib/skip-report.ts';

export type AuditRunner = (root: string) => Promise<string>;

/** Runs `bun audit --json` in `root` and returns its stdout. It exits 1 whenever it finds one. */
async function runBunAudit(root: string): Promise<string> {
	const proc = Bun.spawn(['bun', 'audit', '--json'], {
		cwd: root,
		env: { ...process.env },
		stderr: 'ignore',
		stdout: 'pipe',
	});
	const [out] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
	return out;
}

function parseAudit(out: string): AuditReport | string {
	try {
		const parsed = JSON.parse(out) as unknown;
		if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
			return 'bun audit printed JSON that is not an advisory map';
		}
		return parsed as AuditReport;
	} catch {
		return `bun audit printed no JSON report (${out.trim().slice(0, 120) || 'no output'})`;
	}
}

export async function reportAdvisories(
	root = resolve(import.meta.dir, '..'),
	runAudit: AuditRunner = runBunAudit,
	onSkip?: SkipReportWriter,
): Promise<number> {
	const lockPath = join(root, 'bun.lock');
	if (!existsSync(lockPath)) {
		console.log('[SKIP] report:advisories: no bun.lock to audit.');
		onSkip?.('no bun.lock to audit.');
		return 0;
	}
	let audit: AuditReport | string;
	try {
		audit = parseAudit(await runAudit(root));
	} catch (err) {
		audit = `bun audit did not start (${err instanceof Error ? err.message : String(err)})`;
	}
	if (typeof audit === 'string') {
		console.log(`[SKIP] report:advisories: ${audit}; advisories were not read this run.`);
		onSkip?.(`${audit}; advisories were not read this run.`);
		return 0;
	}
	const report = buildReport(readFileSync(lockPath, 'utf8'), audit);
	const packages = new Set(report.lines.map((line) => line.name)).size;
	for (const line of report.lines) console.log(formatLine(line));
	if (report.lines.length === 0) {
		console.log(
			`[OK] report:advisories: no advisories across ${report.lockedPackages} locked packages.`,
		);
	} else {
		console.log(
			`[WARN] report:advisories: ${report.lines.length} advisories in ${packages} packages across ${report.lockedPackages} locked packages. Report only: this step never fails the gate.`,
		);
	}
	return 0;
}

if (import.meta.main) {
	// The runner's skip report (gate-conventions.md): taken here, and kept from anything this starts.
	const reportSkip = skipReportWriter(env['SMOKESTACK_SKIP_REPORT']);
	delete env['SMOKESTACK_SKIP_REPORT'];
	try {
		parseArgs({ args: process.argv.slice(2), options: {}, strict: true });
	} catch (err) {
		console.error(
			`${err instanceof Error ? err.message : String(err)}\nusage: bun run report:advisories`,
		);
		exit(2);
	}
	exit(await reportAdvisories(undefined, undefined, reportSkip));
}
