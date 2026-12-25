#!/usr/bin/env bun
/**
 * Point git at the delivered Smokestack hooks for this checkout only. Run by `prepare`.
 *
 * A linked worktree shares its repository's config file unless `extensions.worktreeConfig` is on.
 * With it on, this writes `core.hooksPath` to the checkout's own config.worktree, so installing in
 * an upgrade worktree never changes which hooks the main checkout runs. This script never turns the
 * extension on: that is a repository-wide setting, made once on purpose before an upgrade worktree
 * is created (worktree-prepare-shared-hook-path, option W).
 *
 * With it off, the main checkout writes the shared config, which is its own. A linked worktree is
 * refused when the write would change that shared value, because it would repoint every other
 * checkout at hooks their trees may not have. When the value is already right there is nothing to
 * write. The refusal fails the install on purpose, and no variable or flag skips it.
 *
 * Without a git repository (a source archive, a container build) there is nothing to point, and the
 * install goes on without hooks.
 */
import {
	effectiveHooksPath,
	hooksConfigFlag,
	isLinkedWorktree,
} from './smokestack/lib/shared-core/hooks-scope.ts';

const HOOKS_DIR = 'scripts/smokestack/hooks';

function git(root: string, ...args: string[]): { error: string; ok: boolean } {
	const result = Bun.spawnSync(['git', '-C', root, ...args], {
		stderr: 'pipe',
		stdout: 'pipe',
		windowsHide: true,
	});
	return { error: result.stderr.toString().trim(), ok: result.exitCode === 0 };
}

/** Point `root` at the delivered hooks, or say why not. Returns the process exit code. */
function setHooksPath(root: string): number {
	if (Bun.which('git') === null) {
		console.log('[SKIP] set-hooks-path: git is not installed, so no hooks are set.');
		return 0;
	}
	const repository = git(root, 'rev-parse', '--git-dir');
	if (!repository.ok) {
		console.log(`[SKIP] set-hooks-path: no hooks are set. ${repository.error}`);
		return 0;
	}

	const flag = hooksConfigFlag(root);
	if (flag === '--local' && isLinkedWorktree(root)) {
		const shared = effectiveHooksPath(root);
		if (shared === HOOKS_DIR) return 0;
		console.error(
			`set-hooks-path: refused. This is a linked worktree that shares its git config, so setting ` +
				`core.hooksPath here would also change it for the main checkout (now ` +
				`"${shared || 'unset'}"). Nothing was written.\n` +
				`Run this once from the main checkout, then install again:\n` +
				`  git config extensions.worktreeConfig true\n` +
				`See option W of worktree-prepare-shared-hook-path, and "Upgrading in a worktree" in ` +
				`docs/template/DEVELOPMENT.md.`,
		);
		return 1;
	}

	const written = git(root, 'config', flag, 'core.hooksPath', HOOKS_DIR);
	if (written.ok) return 0;
	console.error(`set-hooks-path: git config ${flag} core.hooksPath failed: ${written.error}`);
	return 1;
}

process.exit(setHooksPath(process.cwd()));
