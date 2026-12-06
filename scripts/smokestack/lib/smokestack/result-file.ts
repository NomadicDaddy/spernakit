/**
 * The result file: `.smokestack-result.json` at the repository root, what the last gate run of each
 * mode did, for readers such as aidd's dashboard. The step cache (cache-store.ts) is a cache, not a
 * result: it has no failures, no exit and no sign of a run that was killed.
 *
 * It holds a format version and one entry per mode, `fast` and `full`. A run writes its entry when
 * it starts, with no outcome, and again when it ends. Every write takes the lock beside the file
 * (result-lock.ts), reads the file, replaces only its own mode's entry, and renames a whole
 * temporary file over it, so a reader never sees half of one. At start, under the lock, a run takes
 * the next start sequence number, one more than the highest in the file. A run replaces its mode's
 * entry only when that entry has its own run id or a lower sequence number: a fast and a full run
 * that overlap each keep their entry, and an older run that ends after a newer one of its mode
 * started leaves the newer entry in place. How to read an entry is result-reader/result-status.ts.
 *
 * Like the cache it is one checkout's memory and is never tracked: the runner refuses to start in a
 * work tree that does not ignore it, its lock and its temporary files (`resultIgnoreRefusal`).
 *
 * smokestack owns this file and delivers it with `bun run shared-core:write`. Change it in
 * smokestack; every repository that takes it holds a byte-identical copy.
 */
import { readFileSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';

import type { Identity } from './result-identity.ts';
import type { TreeState } from './result-tree.ts';

import { stageWhole, stagingOf, takeLock } from './result-lock.ts';

export const RESULT_FILE = '.smokestack-result.json';
const RESULT_LOCK = `${RESULT_FILE}.lock`;
const FORMAT_VERSION = 1;

/**
 * Every path the runner writes at the root, each of which git must ignore: the file, its lock, the
 * lock's reclaim file, and the folder every whole file is staged in first. That one is asked about
 * as a folder (the trailing /): git never re-includes a file under an ignored folder, so the files
 * staged there under names of their own are ignored with it. The runner group's manifest
 * `gitignore.paths` is this list, which `shared-core:write` checks before it delivers the runner
 * (shared-core/ignores.ts); runner-result.test.ts holds the two to each other. These constants are
 * not exported: no other delivered file needs them, and a consumer's dead-code gate would report an
 * export only this repository's tests read (runner-exports.test.ts).
 */
const RESULT_PATHS = [
	RESULT_FILE,
	RESULT_LOCK,
	`${RESULT_LOCK}.reclaim`,
	`${stagingOf(RESULT_LOCK)}/`,
];

export type ResultMode = 'fast' | 'full';
export type StepStatus = 'cached' | 'fail' | 'not-run' | 'pass' | 'skip';
export type Outcome = 'fail' | 'interrupted' | 'pass';

export interface StepRecord {
	/** How long the step ran; null for a step that did not run (cached, not run, an onlyIn skip). */
	durationMs: null | number;
	name: string;
	/** Why it was skipped; null for every other status. */
	reason: null | string;
	status: StepStatus;
}

export interface RunPoint {
	/** UTC, ISO. */
	at: string;
	/** HEAD's full object name; null in a repository with no commit yet. */
	head: null | string;
	tree: TreeState;
}

export interface Entry {
	end: null | RunPoint;
	/** The runner's exit code; null until the run ends. */
	exitCode: null | number;
	mode: ResultMode;
	outcome: null | Outcome;
	runId: string;
	runner: Identity;
	sequence: number;
	start: RunPoint;
	steps: StepRecord[];
	/** The runner's smokestack version. */
	version: string;
}

export interface ResultFile {
	entries: Partial<Record<ResultMode, Entry>>;
	version: typeof FORMAT_VERSION;
}

/** The file's parsed content, or null when it is absent, unreadable, or of another format version. */
function readResult(root: string): null | ResultFile {
	let parsed: unknown;
	try {
		parsed = JSON.parse(readFileSync(join(root, RESULT_FILE), 'utf8'));
	} catch {
		return null;
	}
	if (typeof parsed !== 'object' || parsed === null) return null;
	const file = parsed as { entries?: unknown; version?: unknown };
	if (file.version !== FORMAT_VERSION) return null;
	if (typeof file.entries !== 'object' || file.entries === null) return null;
	return parsed as ResultFile;
}

/** Whether `entry` may replace what `file` holds for its mode (see the header). */
function mayReplace(file: ResultFile, entry: Entry): boolean {
	const held = file.entries[entry.mode];
	return held === undefined || held.runId === entry.runId || held.sequence < entry.sequence;
}

/**
 * Puts `file` in place whole: staged under a name of its own in the checked staging folder
 * (result-lock.ts), then renamed over the file, which replaces whatever stands there, a link
 * included, and never writes through it (Roger #85165).
 */
function publish(root: string, file: ResultFile): void {
	const staged = stageWhole(join(root, RESULT_LOCK), `${JSON.stringify(file, null, '\t')}\n`);
	try {
		renameSync(staged, join(root, RESULT_FILE));
	} finally {
		rmSync(staged, { force: true });
	}
}

/**
 * Under the lock: reads the file (an unreadable one or another version starts afresh), lets `make`
 * build this run's entry from the highest sequence number in it, and publishes the entry if it may
 * replace its mode's. Returns the entry, and whether it was published.
 */
export function writeEntry(
	root: string,
	who: Identity,
	make: (highest: number) => Entry,
): { entry: Entry; published: boolean } {
	const held = takeLock(join(root, RESULT_LOCK), who);
	try {
		const file = readResult(root) ?? { entries: {}, version: FORMAT_VERSION };
		const sequences = Object.values(file.entries).map((entry) => entry.sequence);
		const entry = make(Math.max(-1, ...sequences));
		if (!mayReplace(file, entry)) return { entry, published: false };
		file.entries[entry.mode] = entry;
		publish(root, file);
		return { entry, published: true };
	} finally {
		held.release();
	}
}

/**
 * The .gitignore lines that ignore the file and everything written beside it: its lock, the lock's
 * reclaim file and its temporary files. The runner group's manifest entry carries the same lines,
 * and `shared-core:write` adds them to a target that lacks them (shared-core/ignores.ts).
 */
const RESULT_IGNORE_LINES = [`/${RESULT_FILE}`, `/${RESULT_FILE}.*`];

/** Why the runner will not start here, or null: the file, its lock or its temp files are not ignored. */
export function resultIgnoreRefusal(root: string): null | string {
	for (const name of RESULT_PATHS) {
		let run: { exitCode: number; stderr: Buffer };
		try {
			run = Bun.spawnSync(['git', '-C', root, 'check-ignore', '-q', name], {
				stderr: 'pipe',
				stdout: 'ignore',
				windowsHide: true,
			});
		} catch (err) {
			return `git could not be started to check that ${name} is ignored (${String(err)}).`;
		}
		const reason = run.stderr.toString().trim();
		if (run.exitCode === 0) continue;
		if (run.exitCode === 128 && reason.includes('not a git repository')) return null;
		if (run.exitCode === 1) {
			const lines = RESULT_IGNORE_LINES.map((line) => `  ${line}`).join('\n');
			return (
				`${name} is not ignored by git here, and the gate's result is this checkout's own, ` +
				`never to be committed. Add these lines to .gitignore at the repository root:\n${lines}`
			);
		}
		return `git could not say whether ${name} is ignored here (exit ${run.exitCode}: ${reason === '' ? 'no message' : reason}).`;
	}
	return null;
}
