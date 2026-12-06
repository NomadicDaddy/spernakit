/**
 * What git would dispatch for a hook in one checkout, read the way git itself reads it.
 *
 * `git rev-parse --git-path hooks` is git's own answer to where hooks run from. It applies
 * core.hooksPath at every level git reads, a worktree-scoped value in config.worktree included,
 * and with none set it names the common git directory's hooks folder, which is where a linked
 * worktree's hooks really run. Asking git, rather than re-deriving the folder from config, is
 * what lets the deliveries record say what runs and not what ought to (delivered-guards-are-
 * dispatched, criterion 1).
 *
 * READ-ONLY IN THE TARGET. Every git call here passes --no-optional-locks and
 * core.fsmonitor=false, so reading a target neither refreshes its index nor runs an fsmonitor
 * command it configured; nothing here executes a target's hook, gate or script, or stages
 * anything (criterion 7). Hashes are of the raw bytes, line endings included: a hook git runs is
 * the file on disk, so a copy that differs only in line endings is reported as different.
 *
 * smokestack owns this file and delivers it with `bun run shared-core:write`. Change it in
 * smokestack; every repository that takes it holds a byte-identical copy.
 */
import { createHash } from 'node:crypto';
import { accessSync, constants, readFileSync, statSync } from 'node:fs';

/** sha256 of a file's raw bytes. */
export function rawHash(path: string): string {
	return createHash('sha256').update(readFileSync(path)).digest('hex');
}

/**
 * sha256 of the hook at `path` when git would run it, or null when it would not: no regular file
 * there, or one this user may not execute. git looks a hook up with access(X_OK), so a
 * byte-identical copy without its executable bit is ignored on POSIX (Roger #84767). On Windows
 * X_OK reads as existence, as it does for git there.
 */
export function dispatchedHash(path: string): null | string {
	if (statSync(path, { throwIfNoEntry: false })?.isFile() !== true) return null;
	try {
		accessSync(path, constants.X_OK);
	} catch {
		return null;
	}
	return rawHash(path);
}

/** A variable's name as the platform matches it: without regard to case on Windows. */
function fold(name: string): string {
	return process.platform === 'win32' ? name.toUpperCase() : name;
}

/**
 * The variables git sets for the repository a hook runs in (GIT_DIR, GIT_WORK_TREE,
 * GIT_INDEX_FILE and the rest `git rev-parse --local-env-vars` names), folded, or null when git
 * cannot name them. The list is git's own and does not change while a process runs, so git is
 * asked once: every read through `targetEnv` asking again doubled the spawns of a sweep. A failure
 * is not kept, so the next call asks again.
 */
let knownVariables: null | Set<string> = null;
function hookRepoVariables(): null | Set<string> {
	if (knownVariables !== null) return knownVariables;
	const asked = Bun.spawnSync(['git', 'rev-parse', '--local-env-vars'], {
		stderr: 'pipe',
		stdout: 'pipe',
		windowsHide: true,
	});
	if (asked.exitCode !== 0) return null;
	knownVariables = new Set(asked.stdout.toString().split(/\s+/u).filter(Boolean).map(fold));
	return knownVariables;
}

/**
 * Why `command` must not run in this environment, or null when it may: it was started with one of
 * those variables, or git cannot name them. The commands that record deliveries read targets
 * through many git calls besides this file's, and each would answer for the repository whose hook
 * set the variable rather than for the target, so they refuse before reading anything (Roger
 * #84857). The gate's runner restarts itself without them, so a gate never meets this.
 */
export function gitVariablesRefusal(command: string): null | string {
	const names = hookRepoVariables();
	if (names === null) {
		return `${command} cannot tell which git variables it inherited: git rev-parse --local-env-vars failed.`;
	}
	const set = Object.keys(process.env)
		.filter((name) => process.env[name] !== undefined && names.has(fold(name)))
		.sort();
	if (set.length === 0) return null;
	return (
		`${command} refuses to run with ${set.join(', ')} set: every git read would answer for the ` +
		'repository whose hook set them, not the target. Run it outside a git hook.'
	);
}

/**
 * This process's environment without those variables. Run from inside a hook, they would make
 * `git -C <target>` answer for that repository and not the target (Morticia #84806). Null when git
 * cannot name them, so no read is made blind. The ignore checks and the owner's tag check use it
 * too (ignores-git.ts, origin.ts; Roger #85175, #85190).
 */
export function targetEnv(): null | Record<string, string> {
	const drop = hookRepoVariables();
	if (drop === null) return null;
	const env: Record<string, string> = {};
	for (const [name, value] of Object.entries(process.env)) {
		if (value !== undefined && !drop.has(fold(name))) env[name] = value;
	}
	return env;
}

/**
 * Run git in `root` without taking optional locks, running a configured fsmonitor, or inheriting
 * another repository's git variables.
 */
export function readOnlyGit(root: string, args: string[]): null | string {
	const env = targetEnv();
	if (env === null) return null;
	const flags = ['--no-optional-locks', '-c', 'core.fsmonitor=false'];
	const result = Bun.spawnSync(['git', '-C', root, ...flags, ...args], {
		env,
		stderr: 'pipe',
		stdout: 'pipe',
		windowsHide: true,
	});
	return result.exitCode === 0 ? result.stdout.toString().trim() : null;
}

/**
 * The folder git dispatches hooks from in `root`, absolute with forward slashes, or null when
 * git cannot say (not a repository, or git failing). git resolves a relative core.hooksPath
 * against the checkout's top itself, as it does for a hook run from that checkout.
 */
export function hooksFolder(root: string): null | string {
	const folder = readOnlyGit(root, [
		'rev-parse',
		'--path-format=absolute',
		'--git-path',
		'hooks',
	]);
	if (folder === null || folder === '') return null;
	return folder.replaceAll('\\', '/');
}
