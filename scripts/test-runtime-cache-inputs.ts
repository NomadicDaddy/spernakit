/**
 * Proves that each cached step keys the files it reads at run time, which no import follower can
 * see: the public assets the build copies, the documents and assertions the checks read, the
 * licence material the licence gate reads, and the migration files the in-process gates apply.
 *
 * It asks the active runner's own parseStepCache and collectInputs, so it measures exactly what a
 * smoke:qc run would key. A step that is missing, not cached, or cannot be keyed is a failure, never
 * a pass (Roger #61186). Run with a config path to check another smokestack.json, which is how the
 * before-change control is taken.
 *
 * A step whose onlyIn names another package is left out, by the runner's own rule, since the gate
 * never runs it here. That is how a derived app that deleted docs/template/ still passes.
 *
 * A step listed here belongs to every app, so scripts/smoke.json may not mark it templateOnly,
 * which tells an app to leave it out.
 *
 * Records: .aidd/features/smoke-cache-step-keys-omit-read-inputs, REVIEW CORRECTION 2026-11-21;
 * remediation-20261202-template-tests-run-without-template-only-files.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { listedStepFailures } from './lib/smoke/listed-steps.ts';
import { parseStepCache } from './smokestack/lib/smokestack/cache-config.ts';
import { collectInputs } from './smokestack/lib/smokestack/cache-inputs.ts';
import { skipReason } from './smokestack/lib/smokestack/config.ts';

const root = resolve(import.meta.dir, '..');
const configPath = process.argv[2] ?? join(root, 'scripts/smokestack/smokestack.json');

const journal = 'backend/drizzle/meta/_journal.json';
const entries = (
	JSON.parse(readFileSync(join(root, journal), 'utf8')) as { entries: { tag: string }[] }
).entries;
const newest = entries.at(-1)?.tag;
if (!newest) throw new Error(`${journal} lists no migrations`);
const migrations = [journal, `backend/drizzle/${newest}.sql`];

/** The migrating gates whose keys omitted the migration files (probe of 2026-11-21). */
const MIGRATING = [
	'test:api-key-request-signing',
	'test:audit-outcome-filter',
	'test:auth-before-validation',
	'test:auth-rate-limit-state',
	'test:bug-report-whitespace',
	'test:dashboard-share-revoke',
	'test:onboarding-password-step',
	'test:security-fixes',
	'test:step-up-password-message',
	'test:username-parity',
];

// .aidd is never tracked, so .aidd/assertions.md exists only where a checkout has one; the collector
// keys a declared file only when it exists. The repository check therefore asks for it only when
// it is present, and gateConventionsFixture() below proves the declaration on a fixture root, in
// every checkout.
const ASSERTIONS = '.aidd/assertions.md';
const hasAssertions = existsSync(join(root, ASSERTIONS));

// Template sync marks this step onlyIn spernakit in a derived app, which may delete docs/template/.
const VERSION_REFS = 'check:version-refs';
const STACK = 'docs/template/STACK.md';

const EXPECTED: Record<string, string[]> = {
	'build:bundle': ['frontend/public/og-image.svg'],
	// check:feature-integration reads app.ts for the WebSocket mount with readFileSync (Roger #73762).
	// It also walks every frontend source file; main.tsx is one that no component or page imports.
	'check:feature-integration': ['backend/src/app.ts', 'frontend/src/main.tsx'],
	'check:gate-conventions': hasAssertions ? [ASSERTIONS] : [],
	// check:licenses also reads the root LICENSE (the smokestack row's licence) and the smokestack
	// delivery lock (its revision, version and paths).
	'check:licenses': [
		'Dockerfile',
		'licenses/GPL-3.0.txt',
		'.prettierrc',
		'LICENSE',
		'scripts/smokestack/smokestack.lock',
	],
	'check:version-refs': [STACK],
	// It loads the app's modules by name.
	'test:bad-request-recovery': ['frontend/src/api/tokenRefresh.ts', 'frontend/src/main.tsx'],
	'test:gate-scripts': ['Dockerfile', 'frontend/package.json', 'package.json'],
	'test:strip-css-fallbacks': ['bunfig.toml', 'frontend/vite.config.ts'],
	// test:vendored-licenses reads the Bun notice's Source line at run time.
	'test:vendored-licenses': ['licenses/BUN-LICENSE.md', 'licenses/SMOKESTACK-MIT.txt'],
	// frontend/tsconfig.node.json compiles both; no page imports them.
	typecheck: ['frontend/releaseBuildPlugin.ts', 'frontend/vite.config.ts'],
	...Object.fromEntries(MIGRATING.map((name) => [name, migrations])),
};

interface Step {
	cache?: unknown;
	name: string;
	onlyIn?: string;
}

/**
 * package.json's name at `dir`, which the runner matches each step's onlyIn against. Like the
 * runner's readPackageName (config.ts, not exported), a missing or unreadable file gives null.
 */
function packageNameAt(dir: string): null | string {
	try {
		const text = readFileSync(join(dir, 'package.json'), 'utf8');
		const name = (JSON.parse(text) as { name?: unknown }).name;
		return typeof name === 'string' ? name : null;
	} catch {
		return null;
	}
}

/**
 * Whether the runner runs `step` in a repository named `packageName`. It asks the runner's own
 * skipReason (config.ts), so a step template sync marks onlyIn spernakit is left out in a derived
 * app exactly when the gate leaves it out there.
 */
function runsHere(step: Step, packageName: null | string): boolean {
	// skipReason reads only onlyIn; the other fields just make this a runner Step.
	const runnerStep = {
		cache: null,
		description: '',
		heavy: false,
		name: step.name,
		onlyIn: step.onlyIn ?? null,
		run: [],
	};
	return skipReason(runnerStep, packageName) === null;
}

interface Outcome {
	checked: number;
	failures: string[];
	skipped: string[];
}

/** Checks that every expected step that runs at `dir` is cached and keys each of its files. */
async function checkSteps(
	dir: string,
	steps: Step[],
	expected: Record<string, string[]>,
): Promise<Outcome> {
	const outcome: Outcome = { checked: 0, failures: [], skipped: [] };
	const packageName = packageNameAt(dir);
	for (const [name, files] of Object.entries(expected)) {
		const step = steps.find((s) => s.name === name);
		if (!step) {
			outcome.failures.push(`${name}: no such qc step`);
			continue;
		}
		if (!runsHere(step, packageName)) {
			outcome.skipped.push(name);
			continue;
		}
		outcome.checked += files.length;
		let keyed: string[];
		try {
			const spec = parseStepCache(step.cache, name);
			if (spec.state !== 'cached') {
				outcome.failures.push(
					`${name}: not a cached step (${spec.state}), so its key cannot be checked`,
				);
				continue;
			}
			keyed = await collectInputs(dir, spec, new Map());
		} catch (err) {
			outcome.failures.push(
				`${name}: its inputs cannot be collected: ${(err as Error).message}`,
			);
			continue;
		}
		const set = new Set(keyed);
		for (const file of files) {
			if (!set.has(file)) outcome.failures.push(`${name}: does not key ${file}`);
		}
		if (name === 'check:gate-conventions') {
			const extra = keyed.filter((f) => f.startsWith('.aidd/') && f !== ASSERTIONS);
			if (extra.length > 0) {
				outcome.failures.push(`${name}: keys other .aidd files: ${extra.join(', ')}`);
			}
		}
	}
	return outcome;
}

const config = JSON.parse(readFileSync(configPath, 'utf8')) as { qc: { steps: Step[] } };
const here = await checkSteps(root, config.qc.steps, EXPECTED);
const failures = here.failures;

// Every app has check:version-refs in the gate's list, with onlyIn, so its mark is right.
const listed = Object.keys(EXPECTED).filter((name) => name !== VERSION_REFS);
failures.push(...listedStepFailures(root, listed, VERSION_REFS));

/**
 * The same collector over a fixture root holding .aidd/assertions.md and an unrelated .aidd file:
 * the step's cache block must key the first and not the second, whatever this checkout holds.
 */
async function gateConventionsFixture(): Promise<void> {
	const step = config.qc.steps.find((s) => s.name === 'check:gate-conventions');
	if (!step) return; // already reported as a missing step above
	const fixture = mkdtempSync(join(tmpdir(), 'runtime-cache-inputs-'));
	try {
		mkdirSync(join(fixture, '.aidd'));
		writeFileSync(join(fixture, ASSERTIONS), '# assertions\n');
		writeFileSync(join(fixture, '.aidd/unrelated.md'), '# not read by the gate\n');
		const spec = parseStepCache(step.cache, 'check:gate-conventions');
		if (spec.state !== 'cached') return; // already reported above
		const keyed = await collectInputs(fixture, spec, new Map());
		if (!keyed.includes(ASSERTIONS))
			failures.push(`check:gate-conventions: on a fixture root, does not key ${ASSERTIONS}`);
		if (keyed.includes('.aidd/unrelated.md'))
			failures.push(
				'check:gate-conventions: on a fixture root, keys an unrelated .aidd file',
			);
	} catch (err) {
		failures.push(
			`check:gate-conventions: fixture inputs cannot be collected: ${(err as Error).message}`,
		);
	} finally {
		rmSync(fixture, { force: true, recursive: true });
	}
}
await gateConventionsFixture();

/** A Vite plugin nothing imports yet is compiled all the same, so it must be keyed. */
async function typecheckFixture(): Promise<void> {
	const plugin = 'frontend/vite-plugins/unimported.ts';
	const step = config.qc.steps.find((s) => s.name === 'typecheck');
	if (!step) return; // already reported as a missing step above
	const fixture = mkdtempSync(join(tmpdir(), 'runtime-cache-inputs-types-'));
	try {
		mkdirSync(join(fixture, 'frontend/vite-plugins'), { recursive: true });
		writeFileSync(join(fixture, plugin), 'export {};\n');
		const { failures: missed } = await checkSteps(fixture, [step], { typecheck: [plugin] });
		failures.push(...missed.map((failure) => `on a fixture root, ${failure}`));
	} finally {
		rmSync(fixture, { force: true, recursive: true });
	}
}
await typecheckFixture();

/**
 * A derived app's config, where template sync marks check:version-refs onlyIn spernakit: on a
 * fixture root named derived-app with no docs/template/STACK.md, the step is left out and passes,
 * and the same step without onlyIn fails there, so the skip is the runner's rule and not a blind
 * spot.
 */
async function onlyInFixture(): Promise<void> {
	const step = config.qc.steps.find((s) => s.name === VERSION_REFS);
	if (!step) return; // already reported as a missing step above
	const fixture = mkdtempSync(join(tmpdir(), 'runtime-cache-inputs-onlyin-'));
	try {
		writeFileSync(join(fixture, 'package.json'), JSON.stringify({ name: 'derived-app' }));
		const expected = { [VERSION_REFS]: [STACK] };
		const bare: Step = { cache: step.cache, name: step.name };
		const elsewhere = await checkSteps(fixture, [{ ...bare, onlyIn: 'spernakit' }], expected);
		if (elsewhere.failures.length > 0 || !elsewhere.skipped.includes(VERSION_REFS)) {
			failures.push(
				`${VERSION_REFS}: onlyIn spernakit on a derived-app fixture should be left out, got ${elsewhere.failures.join('; ') || 'no skip'}`,
			);
		}
		const everywhere = await checkSteps(fixture, [bare], expected);
		if (everywhere.failures.length === 0) {
			failures.push(
				`${VERSION_REFS}: without onlyIn, a fixture with no ${STACK} should fail but passed`,
			);
		}
	} finally {
		rmSync(fixture, { force: true, recursive: true });
	}
}
await onlyInFixture();

if (failures.length > 0) {
	console.error(`[FAIL] runtime-cache-inputs (${configPath}):`);
	for (const failure of failures) console.error(`  - ${failure}`);
	process.exit(1);
}
const steps = Object.keys(EXPECTED).length - here.skipped.length;
const skipped =
	here.skipped.length === 0
		? 'none left out by onlyIn'
		: `left out by onlyIn: ${here.skipped.join(', ')}`;
console.log(
	`[OK] runtime-cache-inputs: ${String(steps)} steps key all ${String(here.checked)} run-time files checked in this checkout (${skipped}; ${hasAssertions ? `${ASSERTIONS} present` : `${ASSERTIONS} absent here`}). On fixture roots check:gate-conventions keys ${ASSERTIONS} and no other .aidd file, and ${VERSION_REFS} onlyIn another package is left out while the same step without it fails.`,
);
