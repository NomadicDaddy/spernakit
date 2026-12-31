#!/usr/bin/env bun
/**
 * Gate: installing in an upgrade worktree never changes which hooks another checkout runs
 * (`.aidd/features/worktree-prepare-shared-hook-path`, option W).
 *
 * Against a throwaway repository whose main checkout dispatches from `.githooks` and a linked
 * worktree that carries the delivered `scripts/smokestack/hooks`:
 *  1. With `extensions.worktreeConfig` on, this checkout's real `prepare` script, run with
 *     `bun run prepare` in the worktree, writes the worktree's own value and leaves the main
 *     checkout on `.githooks`. `git hook run pre-commit` in each checkout runs that checkout's own
 *     guard before the install, after it, and after the upgrade branch merges into main.
 *  2. hasSmokestackHooksPath (scripts/lib/template/hooks-path.ts) reads the value git dispatches
 *     from: true in the worktree, false in the main checkout.
 *  3. With the extension off, `prepare` in the main checkout writes the shared value (`--local`),
 *     and never turns the extension on. With it on, the main checkout still gets its own value.
 *  4. With the extension off, `bun install` in a linked worktree fails when `prepare` would change
 *     the shared value (another folder, or unset), says how to turn the extension on, and writes
 *     nothing. When the shared value is already the delivered folder, `prepare` passes and writes
 *     nothing.
 *  5. `bun install` without a git repository passes, and sets no hooks.
 * `prepare` runs end to end, the delivered Smokestack guard setup included, since it reads and
 * writes `core.hooksPath` too. It runs this checkout's delivery (0.10.12 or later); an older
 * delivery's setup writes the shared value, which is why the 3.50.4 upgrade note asks for 0.10.12
 * before upgrading in a worktree. Smokestack's lib/shared-core is not copied, so `prepare` is also
 * shown not to depend on its hooks-scope.ts.
 */
import {
	chmodSync,
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

import { hasSmokestackHooksPath } from './lib/template/hooks-path.ts';

const repoRoot = resolve(import.meta.dir, '..');
const PREPARE_FILES = [
	'scripts/set-hooks-path.ts',
	'scripts/smokestack/lib/shared-core/hooks-scope.ts',
	'scripts/smokestack/run-bash.ts',
	'scripts/smokestack/hooks/leak-guard-setup.sh',
];
const failures: string[] = [];
function assert(condition: boolean, message: string): void {
	if (!condition) failures.push(message);
}

function git(cwd: string, ...args: string[]): string {
	const result = Bun.spawnSync(['git', '-C', cwd, ...args], {
		stderr: 'pipe',
		stdout: 'pipe',
		windowsHide: true,
	});
	if (result.exitCode !== 0)
		throw new Error(`git ${args.join(' ')}: ${result.stderr.toString()}`);
	return result.stdout.toString().trim();
}

function config(cwd: string, scope: '--local' | '--worktree', key: string): string {
	const result = Bun.spawnSync(['git', '-C', cwd, 'config', scope, '--get', key], {
		stdout: 'pipe',
		windowsHide: true,
	});
	return result.stdout.toString().trim();
}

/** A pre-commit hook that records which guard ran. */
function writeHook(dir: string, marker: string): void {
	mkdirSync(dir, { recursive: true });
	for (const name of ['pre-commit', 'pre-push']) {
		const file = join(dir, name);
		writeFileSync(
			file,
			`#!/bin/sh\necho ${marker} >> "$(git rev-parse --show-toplevel)/ran.txt"\n`,
		);
		chmodSync(file, 0o755);
	}
}

/** Which guards `git hook run pre-commit` ran in this checkout. */
function guardRuns(cwd: string): string {
	rmSync(join(cwd, 'ran.txt'), { force: true });
	Bun.spawnSync(['git', '-C', cwd, 'hook', 'run', 'pre-commit'], {
		stderr: 'pipe',
		stdout: 'pipe',
		windowsHide: true,
	});
	return existsSync(join(cwd, 'ran.txt'))
		? readFileSync(join(cwd, 'ran.txt'), 'utf8').trim()
		: '';
}

/**
 * Give a checkout what this template's `prepare` runs: the real `prepare` script from this
 * checkout's package.json, the real hooks-path setter and its scope module, and the delivered
 * run-bash.ts and leak-guard-setup.sh. runPrepare points the setup at a patterns file that already
 * exists, so it only does its hooks-path step.
 */
function stagePrepare(dir: string): void {
	const pkg = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8')) as {
		scripts: { prepare: string };
	};
	writeFileSync(
		join(dir, 'package.json'),
		JSON.stringify({ scripts: { prepare: pkg.scripts.prepare } }),
	);
	for (const file of PREPARE_FILES) {
		mkdirSync(dirname(join(dir, file)), { recursive: true });
		copyFileSync(join(repoRoot, file), join(dir, file));
	}
}

/** Run a bun command in the checkout, such as `run prepare` or the install that runs it. */
function bun(cwd: string, ...args: string[]): { code: number; output: string } {
	const patterns = join(dirname(cwd), 'patterns');
	const result = Bun.spawnSync(['bun', ...args], {
		cwd,
		// prepare runs as an install runs it, with the whole environment bun, git and bash need;
		// only the patterns path is pinned to the fixture.
		env: { ...process.env, LEAK_GUARD_PATTERNS: patterns }, // allow-env-spread-policy
		stderr: 'pipe',
		stdout: 'pipe',
		windowsHide: true,
	});
	return {
		code: result.exitCode ?? 1,
		output: `${result.stdout.toString()}${result.stderr.toString()}`,
	};
}

/** Run the checkout's `prepare` exactly as an install does. */
function runPrepare(cwd: string): void {
	const result = bun(cwd, 'run', 'prepare');
	assert(result.code === 0, `prepare failed in ${cwd}: ${result.output}`);
}

function repository(dir: string): void {
	git(dir, 'init', '-q', '-b', 'main');
	git(dir, 'config', 'user.email', 'probe@example.test');
	git(dir, 'config', 'user.name', 'probe');
	writeHook(join(dir, '.githooks'), 'main-guard');
	writeFileSync(join(dir, '.gitignore'), 'ran.txt\n');
	git(dir, 'add', '.');
	git(dir, 'commit', '-q', '-m', 'base');
	git(dir, 'config', '--local', 'core.hooksPath', '.githooks');
}

/** A linked worktree on a branch that carries the delivered, executable Smokestack hooks. */
function upgradeWorktree(main: string, worktree: string): void {
	git(main, 'worktree', 'add', '-q', '-b', 'upgrade', worktree);
	writeHook(join(worktree, 'scripts', 'smokestack', 'hooks'), 'worktree-guard');
	stagePrepare(worktree);
	git(worktree, 'add', 'scripts', 'package.json');
	git(
		worktree,
		'update-index',
		'--chmod=+x',
		'scripts/smokestack/hooks/pre-commit',
		'scripts/smokestack/hooks/pre-push',
	);
	git(worktree, 'commit', '-q', '--no-verify', '-m', 'take smokestack hooks');
}

function worktreeScoped(root: string): void {
	const main = join(root, 'main');
	const worktree = join(root, 'upgrade');
	mkdirSync(main);
	repository(main);
	git(main, 'config', 'extensions.worktreeConfig', 'true');
	upgradeWorktree(main, worktree);
	bothGuards(main, worktree, 'before the install', 'main-guard');

	runPrepare(worktree);
	assert(
		config(main, '--local', 'core.hooksPath') === '.githooks',
		'1: the install must leave main on .githooks',
	);
	assert(
		config(worktree, '--worktree', 'core.hooksPath') === 'scripts/smokestack/hooks',
		'1: the install must write the worktree its own value',
	);
	bothGuards(main, worktree, 'after the install', 'worktree-guard');
	assert(hasSmokestackHooksPath(worktree), '2: the worktree is on the delivered hooks');
	assert(!hasSmokestackHooksPath(main), '2: the main checkout is not');

	git(main, 'merge', '-q', '--ff-only', 'upgrade');
	bothGuards(main, worktree, 'after the merge', 'worktree-guard');

	runPrepare(main);
	assert(hasSmokestackHooksPath(main), '3: with the extension on, main gets the delivered hooks');
}

/** Main runs its own .githooks guard, and the worktree the guard it should have at this stage. */
function bothGuards(main: string, worktree: string, stage: string, worktreeGuard: string): void {
	const mainRan = guardRuns(main);
	assert(mainRan === 'main-guard', `1: ${stage}, main must run its own guard, got "${mainRan}"`);
	const worktreeRan = guardRuns(worktree);
	assert(
		worktreeRan === worktreeGuard,
		`1: ${stage}, the worktree must run ${worktreeGuard}, got "${worktreeRan}"`,
	);
}

function sharedScope(root: string): void {
	const main = join(root, 'plain');
	mkdirSync(main);
	repository(main);
	stagePrepare(main);
	runPrepare(main);
	assert(
		config(main, '--local', 'core.hooksPath') === 'scripts/smokestack/hooks',
		'3: without the extension the shared value is written',
	);
	assert(
		config(main, '--local', 'extensions.worktreeConfig') === '',
		'3: the script must not turn the extension on',
	);
}

/** Install in a linked worktree that shares its git config, for one shared `core.hooksPath`. */
function sharedWorktree(root: string, name: string, shared: string): void {
	const main = join(root, name);
	const worktree = join(root, `${name}-upgrade`);
	mkdirSync(main);
	repository(main);
	upgradeWorktree(main, worktree);
	if (shared === '') git(main, 'config', '--local', '--unset', 'core.hooksPath');
	else git(main, 'config', '--local', 'core.hooksPath', shared);
	const before = readFileSync(join(main, '.git', 'config'), 'utf8');

	const result = bun(worktree, 'install');
	const refused = shared !== 'scripts/smokestack/hooks';
	assert(
		(result.code !== 0) === refused,
		`4: ${name}: the install must ${refused ? 'fail' : 'pass'}, got ${String(result.code)}: ${result.output}`,
	);
	assert(
		result.output.includes('git config extensions.worktreeConfig true') === refused,
		`4: ${name}: the command that fixes it is named only on a refusal: ${result.output}`,
	);
	assert(
		readFileSync(join(main, '.git', 'config'), 'utf8') === before,
		`4: ${name}: the shared config must stay as it was`,
	);
}

function withoutGit(root: string): void {
	const dir = join(root, 'archive');
	mkdirSync(dir);
	stagePrepare(dir);
	const result = bun(dir, 'install');
	assert(result.code === 0, `5: an install without git must pass: ${result.output}`);
	assert(!existsSync(join(dir, '.git')), '5: and it creates no git config');
}

const root = mkdtempSync(join(tmpdir(), 'spernakit-worktree-hooks-'));
writeFileSync(join(root, 'patterns'), '# fixture: present, so the guard setup writes none\n');
try {
	worktreeScoped(root);
	sharedScope(root);
	sharedWorktree(root, 'other-hooks', '.githooks');
	sharedWorktree(root, 'unset-hooks', '');
	sharedWorktree(root, 'same-hooks', 'scripts/smokestack/hooks');
	withoutGit(root);
} finally {
	rmSync(root, { force: true, maxRetries: 3, recursive: true, retryDelay: 200 });
}

if (failures.length > 0) {
	console.error(`worktree hooks path: ${failures.length} failure(s)`);
	for (const failure of failures) console.error(`  - ${failure}`);
	process.exit(1);
}
console.log('worktree hooks path: all checks passed');
