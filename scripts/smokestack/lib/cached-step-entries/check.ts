/**
 * Whether every file a cached qc step or cached fast.replace entry runs is a file its cache keys.
 *
 * The cache keys a step on its declared inputs and on everything those inputs import
 * (cache-inputs.ts, cache-imports.ts). The import walk starts only from declared inputs, so a step
 * whose own script is not one keys none of what that script imports, and an edit there replays a
 * pass recorded over the old code. Asking the cache itself which files it keys, through
 * collectInputs, means this check and the runner cannot disagree about what is keyed.
 *
 * smokestack owns this file and delivers it with `bun run shared-core:write`. Change it in
 * smokestack; every repository that takes it holds a byte-identical copy.
 */
import { type CachedSpec, collectInputs, type Producers } from '../smokestack/cache-inputs.ts';
import { type Config, skipReason, type Step } from '../smokestack/config.ts';
import { runFiles } from './run-files.ts';

interface StepFinding {
	message: string;
	step: string;
}

export interface EntriesResult {
	/** Cached steps that run here and were examined. */
	examined: number;
	/** Files a step runs that its cache does not key, and commands that could not be followed. */
	findings: StepFinding[];
	/** Steps examined that run no repository file, or whose cache cannot be keyed, with why. */
	notChecked: StepFinding[];
}

/** The cached steps that run here: the qc steps, then each fast step that is a replacement. */
function cachedSteps(config: Config): { cache: CachedSpec; step: Step }[] {
	const replacements = (config.fast ?? []).filter((step) => !config.qc.includes(step));
	return [...config.qc, ...replacements].flatMap((step) =>
		step.cache?.state === 'cached' && skipReason(step, config.packageName) === null
			? [{ cache: step.cache, step }]
			: [],
	);
}

export async function checkCachedStepEntries(root: string, config: Config): Promise<EntriesResult> {
	const producers: Producers = new Map(
		config.qc.flatMap((step) =>
			step.cache?.state === 'cached' ? [[step.name, step.cache.outputs] as const] : [],
		),
	);
	const steps = cachedSteps(config);
	const findings: StepFinding[] = [];
	const notChecked: StepFinding[] = [];

	for (const { cache, step } of steps) {
		const run = runFiles(root, step.run);
		for (const message of run.unresolved) findings.push({ message, step: step.name });
		if (run.files.length === 0) {
			if (run.unresolved.length === 0) {
				notChecked.push({ message: 'runs no repository file', step: step.name });
			}
			continue;
		}
		let keyed: Set<string>;
		try {
			keyed = new Set(await collectInputs(root, cache, producers));
		} catch (err) {
			// The runner cannot key it either, so it runs every time and never replays.
			const why = err instanceof Error ? err.message : String(err);
			notChecked.push({
				message: `its inputs cannot be keyed, so it always runs: ${why}`,
				step: step.name,
			});
			continue;
		}
		for (const file of run.files) {
			if (keyed.has(file)) continue;
			findings.push({
				message: `runs ${file}, which its cache does not key`,
				step: step.name,
			});
		}
	}
	return { examined: steps.length, findings, notChecked };
}
