/**
 * Proves a test run left the project's own config/ and data/ alone, from path metadata only:
 * names, sizes and modification times, never file contents. Each directory is described as
 * verified absent, listed file by file, or unreadable, and an unreadable side fails the check,
 * because two failed reads would otherwise compare equal and prove nothing. The auth fixture's
 * isolation gate (test-auth-fixture-isolation.ts) is its consumer.
 */
import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

type Fail = (message: string) => void;

/** Path-level metadata for one file: size and modification time, no contents. */
interface FileFacts {
	readonly mtimeMs: number;
	readonly size: number;
}

/** One project directory: verified absent, listed file by file, or not readable. */
type DirectoryFacts =
	| { readonly files: Readonly<Record<string, FileFacts>>; readonly state: 'listed' }
	| { readonly reason: string; readonly state: 'unreadable' }
	| { readonly state: 'absent' };

/** Metadata for the project paths the fixture must never touch. */
interface ProjectPathMetadata {
	readonly config: DirectoryFacts;
	readonly data: DirectoryFacts;
}

/** SQLite files a running dev server may legitimately write; the data/ check leaves them out. */
const DATABASE_FILE = /\.db(?:-wal|-shm|-journal)?$/;

/** The error's code when it has one, otherwise its message. */
function errorReason(err: unknown): string {
	const code = (err as NodeJS.ErrnoException).code;
	if (code !== undefined) return code;
	return err instanceof Error ? err.message : String(err);
}

/** Names, sizes and mtimes of the files directly in `dir`, leaving out names `skip` matches. */
function describeFiles(dir: string, skip?: RegExp): DirectoryFacts {
	let names: string[];
	try {
		names = readdirSync(dir);
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { state: 'absent' };
		return { reason: errorReason(err), state: 'unreadable' };
	}
	const files: Record<string, FileFacts> = {};
	for (const name of names.filter((entry) => !skip?.test(entry))) {
		try {
			const stats = statSync(join(dir, name));
			if (stats.isFile()) files[name] = { mtimeMs: stats.mtimeMs, size: stats.size };
		} catch (err) {
			// Removed between the listing and the stat: not described, so a comparison sees it go.
			if ((err as NodeJS.ErrnoException).code === 'ENOENT') continue;
			return { reason: `${name}: ${errorReason(err)}`, state: 'unreadable' };
		}
	}
	return { files, state: 'listed' };
}

/**
 * Capture the project config/ directory and the non-database files in data/, metadata only.
 *
 * @param repoRoot - The repository root.
 * @returns What the later comparison checks against.
 */
function captureProjectPaths(repoRoot: string): ProjectPathMetadata {
	return {
		config: describeFiles(join(repoRoot, 'config')),
		data: describeFiles(join(repoRoot, 'data'), DATABASE_FILE),
	};
}

/** Report an unreadable side, a presence change, or every added, removed or changed file. */
function compareFiles(
	label: string,
	before: DirectoryFacts,
	after: DirectoryFacts,
	fail: Fail,
): void {
	if (before.state === 'unreadable' || after.state === 'unreadable') {
		const reasons = [before, after].map((facts) =>
			facts.state === 'unreadable' ? facts.reason : 'read',
		);
		fail(
			`the project ${label}/ could not be read (before: ${reasons[0]}, after: ${reasons[1]}), so it is unverified`,
		);
		return;
	}
	if (before.state !== after.state) {
		fail(
			`the project ${label}/ was ${before.state} before the run and ${after.state} after it`,
		);
		return;
	}
	if (before.state !== 'listed' || after.state !== 'listed') return;
	const names = new Set([...Object.keys(before.files), ...Object.keys(after.files)]);
	for (const name of [...names].sort()) {
		const was = before.files[name];
		const now = after.files[name];
		if (was?.mtimeMs !== now?.mtimeMs || was?.size !== now?.size) {
			fail(`project ${label}/${name} was added, removed or changed during the run`);
		}
	}
}

/**
 * Assert the project paths are metadata-identical to the captured state, read again now. Reading
 * file contents is deliberately not part of this check.
 *
 * @param before - The capture taken before the run.
 * @param repoRoot - The repository root.
 * @param fail - The gate's failure collector.
 */
function expectProjectPathsUntouched(
	before: ProjectPathMetadata,
	repoRoot: string,
	fail: Fail,
): void {
	const after = captureProjectPaths(repoRoot);
	compareFiles('config', before.config, after.config, fail);
	compareFiles('data', before.data, after.data, fail);
}

export { captureProjectPaths, expectProjectPathsUntouched };
