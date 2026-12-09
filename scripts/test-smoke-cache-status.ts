#!/usr/bin/env bun
/**
 * Regression coverage for invocation-scoped cache-status reuse and ordered results, and for the
 * map keying what a step's declared code imports.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { collectDependencyFiles } from './lib/smoke-cache/collect.ts';
import { isKnownSmokeCacheStep, STEP_DEPENDENCIES } from './lib/smoke-cache/dependencies.ts';
import {
	canSkipStep,
	getCacheStatus,
	recordStepResult,
	type SmokeCacheDiagnostics,
} from './smoke-cache.ts';

interface SmokeConfig {
	modes: { qc: { steps: { command: string }[] } };
}

function stepKey(command: string): string {
	return command.match(/bun run (\S+)/)?.[1] ?? command;
}

function assert(condition: boolean, message: string): asserts condition {
	if (!condition) throw new Error(message);
}

const projectRoot = join(import.meta.dir, '..');
const config = (await Bun.file(join(import.meta.dir, 'smoke.json')).json()) as SmokeConfig;
const steps = config.modes.qc.steps.map(({ command }) => stepKey(command));
const unclassified = steps.filter((step) => !isKnownSmokeCacheStep(step));
assert(
	unclassified.length === 0,
	`Every QC step needs a cache classification: ${unclassified.join(', ')}`,
);

// The status path only hashes files for steps with a recorded pass to verify. A cold cache
// (a fresh CI runner restoring a per-commit smoke cache) has none. Seed one recorded pass
// into a DISPOSABLE fixture cache file, never the live project cache the runner reads: a
// manufactured pass must not be able to satisfy a real check, and the live cache must not
// move while this regression runs (Roger 4b5097b7).
const fixtureDir = mkdtempSync(join(tmpdir(), 'spernakit-cache-status-'));
const seededCache = join(fixtureDir, 'seeded', 'smoke-cache.json');
const emptyCache = join(fixtureDir, 'empty', 'smoke-cache.json');
const liveCache = join(projectRoot, 'scripts', 'smoke-cache.json');
const liveBefore = existsSafeBytes(liveCache);

try {
	const seedStep = steps.find((step) => step === 'check-deps');
	if (seedStep)
		await recordStepResult(projectRoot, seedStep, 'pass', 1, { cachePath: seededCache });

	const serial: Awaited<ReturnType<typeof canSkipStep>>[] = [];
	for (const step of steps)
		serial.push(await canSkipStep(projectRoot, step, { cachePath: seededCache }));

	const diagnostics: SmokeCacheDiagnostics = {
		cacheLoads: 0,
		fileReads: new Map(),
		peakHashConcurrency: 0,
	};

	const statuses = await getCacheStatus(projectRoot, steps, diagnostics, {
		cachePath: seededCache,
	});

	assert(
		statuses.length === steps.length,
		'cache status must return one result for every QC step',
	);
	assert(
		statuses.every((status, index) => status.step === steps[index]),
		'bounded-concurrency results must retain the requested step order',
	);
	assert(
		statuses.every(
			(status, index) =>
				status.cached === serial[index]?.skip && status.reason === serial[index]?.reason,
		),
		'optimized status decisions must match independent cache decisions',
	);
	assert(diagnostics.cacheLoads === 1, 'one status invocation must read the cache exactly once');
	assert(diagnostics.fileReads.size > 0, 'the full QC population must exercise file hashing');
	assert(
		[...diagnostics.fileReads.values()].every((count) => count === 1),
		'each normalized dependency file must be read at most once per status invocation',
	);
	assert(
		diagnostics.peakHashConcurrency > 1 && diagnostics.peakHashConcurrency <= 8,
		`file hashing must be concurrent but bounded at eight; saw ${String(diagnostics.peakHashConcurrency)}`,
	);

	// The live project cache is byte-identical before and after everything above.
	assert(
		existsSafeBytes(liveCache).equals(liveBefore),
		'the live project cache must be unchanged by the fixture-seeded regression',
	);

	// A pass recorded in the fixture cache cannot satisfy a check that is missing from
	// another cache: the runner's live cache is in exactly that position on a cold start.
	if (seedStep) {
		const cold = await canSkipStep(projectRoot, seedStep, { cachePath: emptyCache });
		assert(!cold.skip, 'a fixture pass must not satisfy a missing entry in another cache');
	}

	console.log(
		`[OK] ${String(statuses.length)} ordered cache statuses reused one cache read and ` +
			`${String(diagnostics.fileReads.size)} unique file hashes (peak concurrency ` +
			`${String(diagnostics.peakHashConcurrency)}), live cache untouched`,
	);
} finally {
	rmSync(fixtureDir, { force: true, recursive: true });
}

// The map keys what a step's declared code imports, through smokestack's walk. Known positives
// here: test:auth-session-rate-limit declares test-auth-keys.ts, which imports crypto-keys.ts,
// and backend/src, which imports shared/src. Its globs name neither. backend/src also imports
// installed packages, so bun.lock is keyed too, with no lock rule of the app's own.
const authDeps = STEP_DEPENDENCIES['test:auth-session-rate-limit'];
assert(authDeps !== undefined, 'test:auth-session-rate-limit must have a dependency map');
const authFiles = await collectDependencyFiles(projectRoot, authDeps);
for (const file of ['scripts/lib/crypto-keys.ts', 'shared/src/index.ts', 'bun.lock']) {
	assert(authFiles.includes(file), `test:auth-session-rate-limit must key ${file}, its import`);
}

const importsDir = mkdtempSync(join(tmpdir(), 'spernakit-cache-imports-'));
function write(path: string, text: string): void {
	mkdirSync(dirname(join(importsDir, path)), { recursive: true });
	writeFileSync(join(importsDir, path), text);
}

try {
	const step = 'test:smoke-cache-status';
	const deps = STEP_DEPENDENCIES[step];
	assert(deps !== undefined, `${step} must have a dependency map`);
	// The declared script imports a helper outside its globs, which imports another; a third
	// import sits under logs/, which the step excludes.
	write(
		'scripts/test-smoke-cache-status.ts',
		"import './lib/helper.ts';\nimport '../logs/out.ts';\n",
	);
	write('scripts/lib/helper.ts', "export { deep } from './deep.ts';\n");
	write('scripts/lib/deep.ts', 'export const deep = 1;\n');
	write('logs/out.ts', 'export {};\n');
	const keyed = await collectDependencyFiles(importsDir, deps);
	const expected = [
		'scripts/lib/deep.ts',
		'scripts/lib/helper.ts',
		'scripts/test-smoke-cache-status.ts',
	];
	assert(
		keyed.join('\n') === expected.join('\n'),
		`imports are keyed transitively and excludes still apply; keyed: ${keyed.join(', ')}`,
	);

	const cachePath = join(importsDir, 'cache', 'smoke-cache.json');
	await recordStepResult(importsDir, step, 'pass', 1, { cachePath });
	const unchanged = await canSkipStep(importsDir, step, { cachePath });
	assert(unchanged.skip, `an unchanged fixture must replay its pass; got: ${unchanged.reason}`);
	write('scripts/lib/deep.ts', 'export const deep = 2;\n');
	const changed = await canSkipStep(importsDir, step, { cachePath });
	assert(!changed.skip, 'a change to a file reached only by import must re-run the step');

	await recordStepResult(importsDir, step, 'pass', 1, { cachePath });
	write('scripts/lib/deep.ts', "import './gone.ts';\n");
	const recorded = readFileSync(cachePath);
	const broken = await canSkipStep(importsDir, step, { cachePath });
	assert(
		!broken.skip && broken.reason.startsWith('Inputs cannot be keyed'),
		`an import that resolves to no file must run the step; got: ${broken.reason}`,
	);
	await recordStepResult(importsDir, step, 'pass', 1, { cachePath });
	assert(
		readFileSync(cachePath).equals(recorded),
		'a step whose inputs cannot be keyed must record nothing',
	);

	// A package import keys the root bun.lock, so a lockfile change alone re-runs the step.
	write('scripts/lib/deep.ts', "import 'cache-fixture-package';\n");
	write('bun.lock', '{ "lockfileVersion": 1 }\n');
	await recordStepResult(importsDir, step, 'pass', 1, { cachePath });
	const locked = await canSkipStep(importsDir, step, { cachePath });
	assert(locked.skip, `an unchanged lockfile must replay the pass; got: ${locked.reason}`);
	write('bun.lock', '{ "lockfileVersion": 2 }\n');
	const relocked = await canSkipStep(importsDir, step, { cachePath });
	assert(!relocked.skip, 'a bun.lock change must re-run a step whose code imports a package');
	console.log(
		`[OK] the map keys imports: ${String(authFiles.length)} files for ` +
			'test:auth-session-rate-limit, transitive and excluded imports, unkeyable inputs run, ' +
			'a bun.lock change re-runs a package import',
	);
} finally {
	rmSync(importsDir, { force: true, recursive: true });
}

function existsSafeBytes(path: string): Buffer {
	try {
		return readFileSync(path);
	} catch {
		return Buffer.alloc(0);
	}
}
