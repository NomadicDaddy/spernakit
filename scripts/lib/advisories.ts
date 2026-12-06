/**
 * Joins `bun audit --json` output with `bun.lock`, so each advisory can be reported with the
 * version the lockfile holds, the path that reaches it from a workspace's direct dependency, and
 * the first version outside the advisory's vulnerable range.
 *
 * Pure: the caller supplies both texts, so a fixture can drive every case without the network.
 */

type DependencyMap = Record<string, string>;

interface LockMeta {
	dependencies?: DependencyMap;
	optionalDependencies?: DependencyMap;
	peerDependencies?: DependencyMap;
}

type LockEntry = [string, string?, LockMeta?];

interface Lockfile {
	packages: Record<string, LockEntry>;
	workspaces: Record<
		string,
		{
			dependencies?: DependencyMap;
			devDependencies?: DependencyMap;
			name?: string;
			optionalDependencies?: DependencyMap;
		}
	>;
}

export interface AuditAdvisory {
	id?: number;
	severity: string;
	title: string;
	url: string;
	vulnerable_versions: string;
}

export type AuditReport = Record<string, AuditAdvisory[]>;

export interface AdvisoryLine {
	fixed: string;
	locked: string;
	name: string;
	path: string;
	severity: string;
	title: string;
	url: string;
}

export interface AdvisoryReport {
	lines: AdvisoryLine[];
	lockedPackages: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isAdvisory(value: unknown): value is AuditAdvisory {
	return (
		isRecord(value) &&
		typeof value['severity'] === 'string' &&
		typeof value['title'] === 'string' &&
		typeof value['url'] === 'string' &&
		typeof value['vulnerable_versions'] === 'string'
	);
}

/** True when every value is a list of advisories with the four fields the report prints. */
export function isAuditReport(value: unknown): value is AuditReport {
	return (
		isRecord(value) &&
		Object.values(value).every((list) => Array.isArray(list) && list.every(isAdvisory))
	);
}

/**
 * bun.lock is JSON with trailing commas; no string in it ends in `,` before a bracket. Throws when
 * the text is not a lockfile with `packages` and `workspaces` maps whose entries name a package.
 */
export function parseLockfile(text: string): Lockfile {
	const parsed = JSON.parse(text.replace(/,(\s*[}\]])/g, '$1')) as unknown;
	if (!isRecord(parsed) || !isRecord(parsed['packages']) || !isRecord(parsed['workspaces'])) {
		throw new Error('not a bun.lock with packages and workspaces');
	}
	for (const [key, entry] of Object.entries(parsed['packages'])) {
		if (!Array.isArray(entry) || typeof entry[0] !== 'string') {
			throw new Error(`package ${key} has no name@version entry`);
		}
	}
	return parsed as unknown as Lockfile;
}

/** Splits a lock entry's identifier (`name@version`, scoped names included) into its two parts. */
function splitIdent(ident: string): [string, string] {
	const at = ident.lastIndexOf('@');
	return at > 0 ? [ident.slice(0, at), ident.slice(at + 1)] : [ident, ''];
}

function dependencyNames(meta: LockMeta | undefined): string[] {
	return [meta?.dependencies, meta?.optionalDependencies, meta?.peerDependencies].flatMap(
		(deps) => Object.keys(deps ?? {}),
	);
}

/**
 * Where a dependency named `name` resolves from a package installed at `chain` (the package names
 * of its lock key): the deepest nested copy first, then each enclosing level, then the hoisted one.
 */
function resolveKey(
	lock: Lockfile,
	chain: string[],
	name: string,
): { chain: string[]; key: string } | undefined {
	for (let depth = chain.length; depth >= 0; depth--) {
		const at = [...chain.slice(0, depth), name];
		const key = at.join('/');
		if (key in lock.packages) return { chain: at, key };
	}
	return undefined;
}

/**
 * Breadth-first from every workspace's direct dependencies, so the first path found to each lock
 * key is a shortest one. The path is the workspace label, then package names down to the key.
 */
function shortestPaths(lock: Lockfile): Map<string, string[]> {
	const paths = new Map<string, string[]>();
	const queue: { chain: string[]; key: string; path: string[] }[] = [];
	for (const [dir, workspace] of Object.entries(lock.workspaces)) {
		const label = dir === '' ? 'root' : dir;
		const base = dir === '' || workspace.name === undefined ? [] : [workspace.name];
		const direct = [
			workspace.dependencies,
			workspace.devDependencies,
			workspace.optionalDependencies,
		];
		for (const name of direct.flatMap((deps) => Object.keys(deps ?? {}))) {
			const found = resolveKey(lock, base, name);
			if (found !== undefined && !paths.has(found.key)) {
				paths.set(found.key, [label, name]);
				queue.push({ ...found, path: [label, name] });
			}
		}
	}
	for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
		for (const name of dependencyNames(lock.packages[next.key]?.[2])) {
			const found = resolveKey(lock, next.chain, name);
			if (found === undefined || paths.has(found.key)) continue;
			const path = [...next.path, name];
			paths.set(found.key, path);
			queue.push({ ...found, path });
		}
	}
	return paths;
}

const UNDETERMINED = 'not determined';

/**
 * The first fixed version: the upper bound of the alternative of `range` that holds `version`, as
 * long as the whole range excludes it. `<X` gives X; `<=X` gives "above X", checked against the
 * next patch. When another alternative still covers the candidate, the fix is not determined.
 */
export function fixedVersion(range: string, version: string): string {
	for (const alternative of range.split('||').map((part) => part.trim())) {
		if (!Bun.semver.satisfies(version, alternative)) continue;
		const upper = /<(=?)\s*v?(\d+)\.(\d+)\.(\d+)/.exec(alternative);
		if (upper === null) return UNDETERMINED;
		const [, inclusive, major, minor, patch] = upper;
		const bound = `${major}.${minor}.${patch}`;
		const probe = inclusive === '=' ? `${major}.${minor}.${Number(patch) + 1}` : bound;
		if (Bun.semver.satisfies(probe, range)) return UNDETERMINED;
		return inclusive === '=' ? `above ${bound}` : bound;
	}
	return UNDETERMINED;
}

/**
 * Every locked version of every package, each with the shortest path that reaches any of its
 * copies. A version no workspace reaches is described by its lock key instead.
 */
function lockedVersions(lock: Lockfile): Map<string, Map<string, string>> {
	const paths = shortestPaths(lock);
	const best = new Map<string, Map<string, { described: string; hops: number }>>();
	for (const [key, entry] of Object.entries(lock.packages)) {
		const [name, version] = splitIdent(entry[0]);
		const path = paths.get(key);
		const reach =
			path === undefined
				? { described: `${key} (not reached from a workspace)`, hops: Infinity }
				: { described: path.join(' > '), hops: path.length };
		const versions = best.get(name) ?? new Map<string, { described: string; hops: number }>();
		const known = versions.get(version);
		if (known === undefined || reach.hops < known.hops) versions.set(version, reach);
		best.set(name, versions);
	}
	return new Map(
		[...best].map(([name, versions]) => [
			name,
			new Map([...versions].map(([version, reach]) => [version, reach.described])),
		]),
	);
}

export function buildReport(lockText: string, audit: AuditReport): AdvisoryReport {
	const lock = parseLockfile(lockText);
	const byName = lockedVersions(lock);
	const lines: AdvisoryLine[] = [];
	for (const [name, advisories] of Object.entries(audit).sort(([a], [b]) => a.localeCompare(b))) {
		for (const advisory of advisories) {
			for (const [version, path] of byName.get(name) ?? []) {
				if (!Bun.semver.satisfies(version, advisory.vulnerable_versions)) continue;
				const fixed = fixedVersion(advisory.vulnerable_versions, version);
				lines.push({
					fixed,
					locked: version,
					name,
					path,
					severity: advisory.severity,
					title: advisory.title,
					url: advisory.url,
				});
			}
		}
	}
	return { lines, lockedPackages: Object.keys(lock.packages).length };
}

export function formatLine(line: AdvisoryLine): string {
	return `- ${line.name}@${line.locked} ${line.severity}: ${line.title} (${line.url}); fixed in ${line.fixed}; path: ${line.path}`;
}
