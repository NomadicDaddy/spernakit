/**
 * Repository and git IO helpers for the template drift/sync tooling.
 */
import fs from 'node:fs';
import path from 'node:path';

export function resolveSpernakitPath(
	explicit: string | undefined,
	repoRoot: string,
): null | string {
	// 1. Explicit CLI arg
	if (explicit) {
		const resolved = path.resolve(explicit);
		if (fs.existsSync(path.join(resolved, '.git'))) return resolved;
		console.log(`   Warning: --template path is not a git repo: ${resolved}`);
		return null;
	}

	// 2. Environment variable
	const envPath = process.env['SPERNAKIT_PATH'];
	if (envPath) {
		const resolved = path.resolve(envPath);
		if (fs.existsSync(path.join(resolved, '.git'))) return resolved;
		console.log(`   Warning: SPERNAKIT_PATH is not a git repo: ${resolved}`);
		return null;
	}

	// 3. Convention: sibling directory — of the main checkout when this one is a git worktree.
	// A worktree lives elsewhere (D:/applications.worktrees/<app>/<agent>/<task>), so its own
	// ../spernakit does not exist, and the resulting skip let a worktree commit report a drift pass
	// on a check that never ran (deeper d513381).
	const roots = [repoRoot];
	const main = mainCheckoutRoot(repoRoot);
	if (main && main !== repoRoot) roots.push(main);
	for (const root of roots) {
		const sibling = path.resolve(path.join(root, '..', 'spernakit'));
		if (fs.existsSync(path.join(sibling, '.git'))) return sibling;
	}

	console.log('   Warning: spernakit repo not found at ../spernakit');
	console.log('   Use --template /path/to/spernakit or set SPERNAKIT_PATH');
	return null;
}

/**
 * The main checkout behind a git worktree, or null when `repoRoot` is not a worktree.
 *
 * A worktree's `.git` is a file (`gitdir: <main>/.git/worktrees/<name>`), and that directory's
 * `commondir` names the shared `.git` relative to itself. Read from disk rather than asked of git so
 * the lookup stays synchronous and needs no git on PATH.
 */
function mainCheckoutRoot(repoRoot: string): null | string {
	try {
		const dotGit = path.join(repoRoot, '.git');
		if (!fs.statSync(dotGit).isFile()) return null;
		const pointer = /^gitdir:\s*(.+)$/m.exec(fs.readFileSync(dotGit, 'utf8'))?.[1]?.trim();
		if (!pointer) return null;
		const gitDir = path.resolve(repoRoot, pointer);
		const common = fs.readFileSync(path.join(gitDir, 'commondir'), 'utf8').trim();
		return path.dirname(path.resolve(gitDir, common));
	} catch {
		return null;
	}
}

export function readSpernakitVersion(repoRoot: string): null | string {
	const pkgPath = path.join(repoRoot, 'package.json');
	try {
		const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as Record<string, unknown>;
		const version = pkg['spernakit_version'] as string | undefined;
		if (version) return version;

		// If this is spernakit itself, there's no spernakit_version field
		const name = pkg['name'] as string | undefined;
		if (name === 'spernakit') return null;

		console.log('   Warning: No spernakit_version field in package.json');
		return null;
	} catch {
		console.log('   Warning: Could not read package.json');
		return null;
	}
}

export function isSpernakitItself(repoRoot: string): boolean {
	const pkgPath = path.join(repoRoot, 'package.json');
	try {
		const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as Record<string, unknown>;
		return pkg['name'] === 'spernakit';
	} catch {
		return false;
	}
}

export function gitTagExists(spernakitPath: string, version: string): boolean {
	const result = Bun.spawnSync(['git', '-C', spernakitPath, 'rev-parse', `v${version}`], {
		stderr: 'pipe',
		stdout: 'pipe',
		windowsHide: true,
	});
	return result.exitCode === 0;
}

export function getTemplateFileAtVersion(
	spernakitPath: string,
	version: string,
	filePath: string,
): null | string {
	const result = Bun.spawnSync(['git', '-C', spernakitPath, 'show', `v${version}:${filePath}`], {
		stderr: 'pipe',
		stdout: 'pipe',
		windowsHide: true,
	});
	if (result.exitCode !== 0) return null;
	return result.stdout.toString();
}

/**
 * The text of many template files at `v<version>`, by path, read in one git process: starting one
 * for each of some 1,500 files took most of a minute. A path the version doesn't have is left out.
 */
export function getTemplateFilesAtVersion(
	spernakitPath: string,
	version: string,
	filePaths: string[],
): Map<string, string> {
	const result = Bun.spawnSync(['git', '-C', spernakitPath, 'cat-file', '--batch'], {
		stderr: 'pipe',
		stdin: Buffer.from(filePaths.map((filePath) => `v${version}:${filePath}\n`).join('')),
		stdout: 'pipe',
		windowsHide: true,
	});
	if (result.exitCode !== 0) {
		throw new Error(
			`git cat-file failed in ${spernakitPath}: ${result.stderr.toString().trim()}`,
		);
	}
	const files = new Map<string, string>();
	const out = result.stdout;
	let at = 0;
	for (const filePath of filePaths) {
		// One answer per path, in order: `<id> blob <size>\n<bytes>\n`, or `<name> missing\n`.
		const lineEnd = out.indexOf('\n', at);
		if (lineEnd === -1) throw new Error(`git cat-file stopped before ${filePath}`);
		const size = / blob (\d+)$/.exec(out.toString('utf8', at, lineEnd))?.[1];
		at = lineEnd + 1;
		if (size === undefined) continue;
		files.set(filePath, out.toString('utf8', at, at + Number(size)));
		at += Number(size) + 1;
	}
	return files;
}

/** The git blob id of `filePath` in the template at `v<version>`, or null when it has none. */
export function getTemplateBlobAtVersion(
	spernakitPath: string,
	version: string,
	filePath: string,
): null | string {
	const result = Bun.spawnSync(
		['git', '-C', spernakitPath, 'rev-parse', '--verify', '--quiet', `v${version}:${filePath}`],
		{ stderr: 'pipe', stdout: 'pipe', windowsHide: true },
	);
	if (result.exitCode !== 0) return null;
	return result.stdout.toString().trim();
}

export function readLocalFile(repoRoot: string, filePath: string): null | string {
	const fullPath = path.join(repoRoot, filePath);
	try {
		return fs.readFileSync(fullPath, 'utf8');
	} catch {
		return null;
	}
}

/** Presence-only check for an app-relative path — the deletion detector never needs the contents. */
export function fileExistsInApp(repoRoot: string, filePath: string): boolean {
	return fs.existsSync(path.join(repoRoot, filePath));
}

function gitOutput(args: string[]): null | string {
	const result = Bun.spawnSync(['git', ...args], {
		stderr: 'pipe',
		stdout: 'pipe',
		windowsHide: true,
	});
	return result.exitCode === 0 ? result.stdout.toString() : null;
}

/** Every path in the template's tree at `v<version>`; empty when the tag cannot be listed. */
export function listTemplateTree(spernakitPath: string, version: string): string[] {
	const out = gitOutput(['-C', spernakitPath, 'ls-tree', '--name-only', '-r', `v${version}`]);
	return (out ?? '').split('\n').filter(Boolean);
}

/**
 * Every blob `filePath` has held in the template's history up to and including `v<version>`, read
 * from the new-blob column of `git log --raw`. Empty when the path has no history there.
 */
export function templateBlobHistory(
	spernakitPath: string,
	version: string,
	filePath: string,
): Set<string> {
	const out = gitOutput([
		'-C',
		spernakitPath,
		'log',
		'--no-abbrev',
		'--format=',
		'--raw',
		`v${version}`,
		'--',
		filePath,
	]);
	const blobs = new Set<string>();
	for (const line of (out ?? '').split('\n')) {
		// `:100644 100644 <old> <new> M\t<path>`; a deletion's new blob is all zeros.
		const blob = line.split('\t')[0]?.split(' ')[3];
		if (blob !== undefined && /^[0-9a-f]{40,64}$/.test(blob) && !/^0+$/.test(blob))
			blobs.add(blob);
	}
	return blobs;
}

/**
 * The blob id git would store for the app's copy of `filePath`, with the app repository's own
 * filters applied (so a CRLF checkout hashes as its LF blob), or null when it cannot be hashed.
 * Given a file rather than stdin, `git hash-object` selects filters from that file's own path, the
 * same as `--path=<filePath>`; only `--no-filters` skips them. test-template-deletions section 10
 * holds a CRLF copy to that.
 */
export function hashAppFile(repoRoot: string, filePath: string): null | string {
	const out = gitOutput(['-C', repoRoot, 'hash-object', '--', filePath]);
	return out === null ? null : out.trim();
}
