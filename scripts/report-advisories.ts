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

import {
	type AdvisoryReport,
	type AuditReport,
	buildReport,
	formatLine,
	isAuditReport,
} from './lib/advisories.ts';
import { skipReportWriter, type SkipReportWriter } from './lib/skip-report.ts';

export type AuditRunner = (root: string) => Promise<string>;

/**
 * What `bun audit` needs to find itself, its config and the registry: the process basics, Bun's
 * install and cache folders, the registry address and proxy or certificate settings. Credentials
 * are left out on purpose. The public registry needs none, and an audit a private registry refuses
 * prints no report, which the step reports as a skip.
 */
const AUDIT_ENV_KEYS = [
	'APPDATA',
	'BUN_CONFIG_REGISTRY',
	'BUN_INSTALL',
	'BUN_INSTALL_CACHE_DIR',
	'COMSPEC',
	'HOME',
	'HTTP_PROXY',
	'HTTPS_PROXY',
	'LOCALAPPDATA',
	'NO_PROXY',
	'NODE_EXTRA_CA_CERTS',
	'NPM_CONFIG_REGISTRY',
	'PATH',
	'PATHEXT',
	'SSL_CERT_DIR',
	'SSL_CERT_FILE',
	'SYSTEMDRIVE',
	'SYSTEMROOT',
	'TEMP',
	'TMP',
	'TMPDIR',
	'USERPROFILE',
	'WINDIR',
	'XDG_CACHE_HOME',
	'XDG_CONFIG_HOME',
] as const;

/**
 * The audit child's environment: only AUDIT_ENV_KEYS, matched without regard to case because
 * Windows names (`Path`, `SystemRoot`) and lower-case proxy variables differ only in case.
 */
export function auditEnv(source: NodeJS.ProcessEnv): Record<string, string> {
	const wanted = new Set<string>(AUDIT_ENV_KEYS);
	const picked: Record<string, string> = {};
	const seen = new Set<string>();
	for (const [key, value] of Object.entries(source)) {
		const upper = key.toUpperCase();
		if (value === undefined || !wanted.has(upper) || seen.has(upper)) continue;
		seen.add(upper);
		picked[key] = value;
	}
	return picked;
}

/** Runs `bun audit --json` in `root` and returns its stdout. It exits 1 whenever it finds one. */
async function runBunAudit(root: string): Promise<string> {
	const proc = Bun.spawn(['bun', 'audit', '--json'], {
		cwd: root,
		env: auditEnv(env),
		stderr: 'ignore',
		stdout: 'pipe',
	});
	const [out] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
	return out;
}

function message(err: unknown): string {
	return err instanceof Error ? err.message : String(err);
}

/** The audit's advisory map, or why its output is not one. */
function parseAudit(out: string): AuditReport | string {
	let parsed: unknown;
	try {
		parsed = JSON.parse(out);
	} catch {
		return `bun audit printed no JSON report (${out.trim().slice(0, 120) || 'no output'})`;
	}
	return isAuditReport(parsed) ? parsed : 'bun audit printed JSON that is not an advisory map';
}

/** The report, or why it could not be built from this bun.lock and audit. */
function buildFromLock(lockPath: string, audit: AuditReport): AdvisoryReport | string {
	try {
		return buildReport(readFileSync(lockPath, 'utf8'), audit);
	} catch (err) {
		return `bun.lock could not be read against the audit (${message(err)})`;
	}
}

/**
 * Prints the report and always returns 0: option (b) is a report, so nothing it meets fails the
 * gate. Anything that stops it from reading the advisories is a skip, reported to the runner.
 */
export async function reportAdvisories(
	root = resolve(import.meta.dir, '..'),
	runAudit: AuditRunner = runBunAudit,
	onSkip?: SkipReportWriter,
): Promise<number> {
	const skip = (reason: string): number => {
		console.log(`[SKIP] report:advisories: ${reason}; advisories were not read this run.`);
		onSkip?.(`${reason}; advisories were not read this run.`);
		return 0;
	};
	const lockPath = join(root, 'bun.lock');
	if (!existsSync(lockPath)) return skip('no bun.lock to audit');
	let audit: AuditReport | string;
	try {
		audit = parseAudit(await runAudit(root));
	} catch (err) {
		audit = `bun audit did not start (${message(err)})`;
	}
	if (typeof audit === 'string') return skip(audit);
	const report = buildFromLock(lockPath, audit);
	if (typeof report === 'string') return skip(report);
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
