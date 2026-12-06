#!/usr/bin/env bun
/**
 * Test: the report-only advisory step (`report:advisories`, record
 * remediation-20261206-check-deps-runs-no-advisory-audit, option (b) #86758) reports what a
 * lockfile holds and never fails the gate.
 *
 * Against fixture lockfiles and a fixed `bun audit --json` report, with no network:
 *  1. A lockfile holding a known-advisory version (cross-spawn 7.0.6) makes the step report it,
 *     with the locked version, its path from the root workspace's direct dependency, and the first
 *     fixed version. The step still exits 0.
 *  2. A package locked at two versions is reported only at the one inside the vulnerable range, and
 *     the nested copy's path runs from the backend workspace's direct dependency, even when an
 *     unreachable copy of the same version comes first in the lockfile.
 *  3. The same lockfile with cross-spawn at a fixed version reports nothing for it.
 *  4. An audit that prints no JSON, or that cannot start, prints `[SKIP]`, tells the runner's skip
 *     writer, and exits 0.
 *  5. fixedVersion reads `<X` as X and `<=X` as "above X".
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { type AuditReport, buildReport, fixedVersion } from './lib/advisories.ts';
import { reportAdvisories } from './report-advisories.ts';

const failures: string[] = [];
function expect(condition: boolean, message: string): void {
	if (!condition) failures.push(message);
}

function lockfile(crossSpawn: string): string {
	return `{
  "lockfileVersion": 1,
  "workspaces": {
    "": { "name": "fixture", "devDependencies": { "eslint": "10.0.0", "zod": "4.6.7", }, },
    "backend": { "name": "fixture-backend", "dependencies": { "swagger": "1.0.0", }, },
  },
  "packages": {
    "cross-spawn": ["cross-spawn@${crossSpawn}", "", {}, "sha512-a"],
    "eslint": ["eslint@10.0.0", "", { "dependencies": { "cross-spawn": "^7.0.6" } }, "sha512-b"],
    "fixture-backend": ["fixture-backend@workspace:backend"],
    "orphan/zod": ["zod@3.25.76", "", {}, "sha512-f"],
    "swagger": ["swagger@1.0.0", "", { "dependencies": { "zod": "^3.23.8" } }, "sha512-c"],
    "swagger/zod": ["zod@3.25.76", "", {}, "sha512-d"],
    "zod": ["zod@4.6.7", "", {}, "sha512-e"],
  }
}
`;
}

const AUDIT: AuditReport = {
	'cross-spawn': [
		{
			severity: 'high',
			title: 'spawn fixture',
			url: 'https://example.test/a',
			vulnerable_versions: '>=7.0.0 <7.1.1',
		},
	],
	zod: [
		{
			severity: 'high',
			title: 'zod fixture',
			url: 'https://example.test/b',
			vulnerable_versions: '<4.6.6',
		},
	],
};

const vulnerable = buildReport(lockfile('7.0.6'), AUDIT);
const spawn = vulnerable.lines.find((line) => line.name === 'cross-spawn');
expect(
	spawn?.locked === '7.0.6',
	`1: cross-spawn 7.0.6 must be reported, got ${JSON.stringify(spawn)}`,
);
expect(
	spawn?.path === 'root > eslint > cross-spawn',
	`1: path must start at the direct dependency, got ${spawn?.path}`,
);
expect(spawn?.fixed === '7.1.1', `1: fixed version must be 7.1.1, got ${spawn?.fixed}`);
expect(
	vulnerable.lockedPackages === 7,
	`1: 7 locked packages expected, got ${vulnerable.lockedPackages}`,
);

const zods = vulnerable.lines.filter((line) => line.name === 'zod');
expect(
	zods.length === 1 && zods[0]?.locked === '3.25.76',
	`2: only zod 3.25.76 is in range, got ${JSON.stringify(zods)}`,
);
expect(
	zods[0]?.path === 'backend > swagger > zod',
	`2: nested zod path must run from backend, got ${zods[0]?.path}`,
);

const fixedLock = buildReport(lockfile('7.1.1'), AUDIT);
expect(
	!fixedLock.lines.some((line) => line.name === 'cross-spawn'),
	'3: cross-spawn 7.1.1 must not be reported',
);

expect(
	fixedVersion('>=7.4.0 <=11.0.7', '10.2.6') === 'above 11.0.7',
	'5: `<=X` must read as above X',
);
expect(
	fixedVersion('<1.0.0 || >=2.0.0 <2.3.1', '2.1.0') === '2.3.1',
	'5: the matching alternative must give the bound',
);

const root = mkdtempSync(join(tmpdir(), 'spernakit-report-advisories-'));
try {
	writeFileSync(join(root, 'bun.lock'), lockfile('7.0.6'));
	const reported = await reportAdvisories(root, async () => JSON.stringify(AUDIT));
	expect(reported === 0, `1: the step must exit 0 with advisories present, got ${reported}`);

	for (const [label, runner] of [
		['no JSON', async () => 'error: could not reach the registry'],
		['no start', async () => Promise.reject(new Error('spawn failed'))],
	] as const) {
		const skips: string[] = [];
		const code = await reportAdvisories(root, runner, (reason) => skips.push(reason));
		expect(code === 0, `4 (${label}): a skipped audit must exit 0, got ${code}`);
		expect(
			skips.length === 1,
			`4 (${label}): the runner must hear one skip, got ${skips.length}`,
		);
	}
} finally {
	rmSync(root, { force: true, maxRetries: 3, recursive: true, retryDelay: 200 });
}

if (failures.length > 0) {
	console.error(`report advisories: ${failures.length} failure(s)`);
	for (const failure of failures) console.error(`  - ${failure}`);
	process.exit(1);
}
console.log('report advisories: all checks passed');
