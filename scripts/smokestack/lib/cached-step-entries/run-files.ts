/**
 * The repository files a gate step's command runs: the script files it names, and those of every
 * package script it reaches through `bun run`, however deep the chain. A command is parsed as
 * check:script-targets parses one (check-script-targets.ts), so the two gates never disagree about
 * what a command names. A file named inside a manifest in another directory (`bun run --cwd dir x`,
 * or `bun --cwd dir run x`) is read relative to that directory, as the runner of that script would
 * read it, and that manifest is itself a run file: the cache keys only the root package.json's
 * scripts (cache.ts), so an edit to `dir/package.json` must reach the key through an input.
 *
 * Not followed: `bun test` with no path names no file, though it runs every test file it finds, so a
 * step that runs it bare is listed as running no repository file.
 *
 * smokestack owns this file and delivers it with `bun run shared-core:write`. Change it in
 * smokestack; every repository that takes it holds a byte-identical copy.
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, posix } from 'node:path';

import { commandFileReferences, commandTaskReferences } from '../../check-script-targets.ts';

export interface RunFiles {
	/** Repository-relative paths with forward slashes, sorted. */
	files: string[];
	/** Why part of the command could not be followed. Empty when all of it was. */
	unresolved: string[];
}

function isFile(path: string): boolean {
	return statSync(path, { throwIfNoEntry: false })?.isFile() === true;
}

/** The scripts of the manifest in `dir`, or null when there is none. */
function manifestScripts(root: string, dir: string): null | Record<string, string> {
	const path = join(root, dir, 'package.json');
	if (!existsSync(path)) return null;
	const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'));
	if (parsed === null || typeof parsed !== 'object' || !('scripts' in parsed)) return {};
	const scripts = parsed.scripts;
	if (scripts === null || typeof scripts !== 'object' || Array.isArray(scripts)) return {};
	const out: Record<string, string> = {};
	for (const [name, command] of Object.entries(scripts)) {
		if (typeof command === 'string') out[name] = command;
	}
	return out;
}

function repositoryPath(dir: string, path: string): string {
	return posix.normalize(posix.join(dir, path.replaceAll('\\', '/')));
}

function manifestName(dir: string): string {
	return dir === '.' ? 'package.json' : `${dir}/package.json`;
}

/** The files `argv` runs, from the repository at `root`. */
export function runFiles(root: string, argv: readonly string[]): RunFiles {
	const files = new Set<string>();
	const unresolved: string[] = [];
	const followed = new Set<string>();

	function follow(dir: string, command: string, via: string): void {
		const named = commandFileReferences(command);
		for (const reference of named) {
			const path = repositoryPath(dir, reference);
			if (isFile(join(root, path))) files.add(path);
			else unresolved.push(`${via} names ${path}, which is not a file`);
		}
		for (const { dir: taskDir, task } of commandTaskReferences(command)) {
			// `bun run scripts/x.ts` runs a file, which the loop above has already taken.
			if (named.includes(task)) continue;
			const where = repositoryPath(dir, taskDir);
			const key = `${where}\0${task}`;
			if (followed.has(key)) continue;
			followed.add(key);
			const body = manifestScripts(root, where)?.[task];
			if (body === undefined) {
				unresolved.push(
					`${via} runs ${task}, which ${manifestName(where)} does not define`,
				);
				continue;
			}
			if (where !== '.') files.add(manifestName(where));
			follow(where, body, `script ${task}`);
		}
	}

	follow('.', argv.join(' '), 'the step');
	return { files: [...files].sort(), unresolved };
}
