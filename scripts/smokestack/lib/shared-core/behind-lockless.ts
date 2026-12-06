/**
 * A copy an installer put in a repository the writer has never delivered to can lag the owner
 * without being altered, as a locked delivery can (behind.ts).
 *
 * Such a repository has no lock, so nothing in it says which release its copies came from. The
 * owner says so instead, with a reviewed BASELINE per lockless group in baselines.json. Creating a
 * tag never changes a result here. An earlier rule took the newest tag before HEAD as every lockless
 * group's release, so each release tag moved it and turned unchanged copies to drift
 * (a-release-tag-keeps-lockless-copies-behind). A group reads as behind only when ALL of these
 * hold, and its differing files then name the baseline:
 *
 * - The owner's record of deliveries for this fleet root was read and has no entry for it, and its
 *   departed list was read and does not name it (check.ts). A missing record grants nothing.
 * - It holds no lock and its own history never tracked one, at either lock path. A repository that
 *   was delivered to, lost its lock and was then forgotten (deliveries:forget) has a lock in its
 *   history. Rewriting that history away is two deliberate acts, and is the accepted residual.
 * - baselines.json was read and records a baseline for this repository's group, found by own keys
 *   and the exact directory name, as deliveries.json is. Its tag still peels to the recorded commit,
 *   that commit precedes the owner's HEAD, and the whole group is that release: every synced path
 *   the owner's manifest gave the group at that commit is present and holds one of its variants
 *   there, or is the group's hook holding a chain that is the repository's own.
 *
 * Anything else is drift: no baseline; a file missing, from another release, or a group mixing
 * releases; a tag moved or gone; a baselines.json missing or unreadable. A drift finding in a group
 * that has a baseline names the release it was expected to match.
 *
 * WHAT baselines.json IS. One untracked file beside deliveries.json at the owner's config root,
 * gitignored like it: `{ "roots": { <root key>: { <directory>: { <group>: { "tag", "commit" } } } } }`,
 * with deliveries.ts's root keys and the full commit the tag peels to. Only the owner's
 * `baselines:record` writes it, from a reviewed proposal (scripts/shared-core-baselines.ts); that
 * code is not delivered. Lost or damaged, it fails closed, and the way back is propose, review and
 * record again, never an edit by hand.
 *
 * smokestack owns this file and delivers it with `bun run shared-core:write`. Change it in
 * smokestack; every repository that takes it holds a byte-identical copy.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join, posix, relative } from 'node:path';

import type { Finding } from './check.ts';
import type { SharedCoreGroup } from './manifest.ts';
import type { Target } from './targets.ts';

import { rootKey } from './deliveries.ts';
import { hookClaim } from './hook.ts';
import { hashShared, LOCK_FILE, PREVIOUS_LOCK_FILE } from './lock.ts';
import { deliveredAt, syncedPathsAt } from './origin.ts';
import { readShared } from './owner.ts';
import { configRoot } from './roots.ts';
import { runCache } from './run-cache.ts';

export const BASELINES_FILE = 'baselines.json';

export interface Baseline {
	/** The full commit `refs/tags/<tag>` peeled to when the baseline was recorded. */
	commit: string;
	tag: string;
}

/** One fleet root's baselines: by directory, then by group. */
export type Baselines = Record<string, Record<string, Baseline>>;

/** What the allowance reads beyond the record of deliveries, once for the run (check.ts). */
export interface LocklessRecords {
	baselines: Baselines;
	/** Every directory forgotten under this root (departed.ts), and any a write left pending. */
	departed: Set<string>;
}

const TAG = /^v[0-9A-Za-z][0-9A-Za-z.+-]*$/u;
const COMMIT = /^[0-9a-f]{40}$/u;

/** Whether `name` is a tag a baseline may name: v*, of letters, digits and `.+-` only. */
export function isReleaseTag(name: string): boolean {
	return TAG.test(name);
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** `record[key]` only where `key` is the record's own: never a member of its prototype. */
function own<T>(record: Record<string, T>, key: string): T | undefined {
	return Object.hasOwn(record, key) ? record[key] : undefined;
}

/** `value` as a baseline: only a v* `tag` and a full `commit`. Throws, naming `where`, otherwise. */
export function asBaseline(value: unknown, where: string): Baseline {
	const tag = isRecord(value) ? value['tag'] : undefined;
	const commit = isRecord(value) ? value['commit'] : undefined;
	if (
		!isRecord(value) ||
		Object.keys(value).length !== 2 ||
		typeof tag !== 'string' ||
		!isReleaseTag(tag) ||
		typeof commit !== 'string' ||
		!COMMIT.test(commit)
	) {
		throw new Error(`${where}: expected only "tag", a v* tag, and "commit", a full commit id.`);
	}
	return { commit, tag };
}

function entriesOf(value: unknown, where: string): [string, unknown][] {
	if (!isRecord(value)) throw new Error(`${where} must be an object.`);
	return Object.entries(value);
}

/** Every root's baselines, by root key. Empty when the file is not there; throws on one it can't read. */
export function readAllBaselines(ownerRoot: string): Record<string, Baselines> {
	const path = join(configRoot(ownerRoot), BASELINES_FILE);
	return existsSync(path) ? parseBaselines(readFileSync(path, 'utf8'), path) : {};
}

/** A baselines file's text, read as readAllBaselines reads the file; `path` names it in a refusal. */
export function parseBaselines(text: string, path: string): Record<string, Baselines> {
	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch (err) {
		const reason = err instanceof Error ? err.message : String(err);
		throw new Error(`${path}: is not JSON (${reason}).`, { cause: err });
	}
	if (!isRecord(parsed) || Object.keys(parsed).length !== 1 || !isRecord(parsed['roots'])) {
		throw new Error(`${path}: expected an object holding only "roots".`);
	}
	// Object.fromEntries defines own keys, so a name like __proto__ stays an ordinary entry.
	return Object.fromEntries(
		entriesOf(parsed['roots'], path).map(([root, section]) => [
			root,
			Object.fromEntries(
				entriesOf(section, `${path}: root ${root}`).map(([directory, groups]) => [
					directory,
					Object.fromEntries(
						entriesOf(groups, `${path}: ${directory} under ${root}`).map(
							([name, b]) => [
								name,
								asBaseline(b, `${path}: ${name} in ${directory} under ${root}`),
							],
						),
					),
				]),
			),
		]),
	);
}

/**
 * The sweep's read for one fleet root: empty where the owner records no baselines for it, and empty,
 * with a warning, where the file cannot be read. Either way no lockless group takes the allowance.
 */
export function baselinesOrNone(ownerRoot: string, fleetRoot: string): Baselines {
	try {
		return own(readAllBaselines(ownerRoot), rootKey(fleetRoot)) ?? {};
	} catch (err) {
		const reason = err instanceof Error ? err.message : String(err);
		console.error(`[WARN] ${reason} No lockless repository takes the allowance.`);
		return {};
	}
}

/** The baseline recorded for `directory`'s `group`, by own keys and the exact directory name. */
export function baselineFor(
	baselines: Baselines,
	directory: string,
	group: string,
): Baseline | null {
	const groups = own(baselines, directory);
	return (groups === undefined ? undefined : own(groups, group)) ?? null;
}

function git(root: string, args: string[]): null | string {
	const result = Bun.spawnSync(['git', '-C', root, ...args], {
		stderr: 'pipe',
		stdout: 'pipe',
		windowsHide: true,
	});
	return result.exitCode === 0 ? result.stdout.toString() : null;
}

const lockHistory = runCache<string, boolean>();

/**
 * Whether the repository's own history has ever tracked a lock, at either path. Asked once per
 * repository, not once per group (Morticia, 4d81097 review).
 */
export function everLocked(root: string): boolean {
	const cached = lockHistory.get(root);
	if (cached !== undefined) return cached;
	const log = git(root, [
		'log',
		'--all',
		'--format=%H',
		'-1',
		'--',
		LOCK_FILE,
		PREVIOUS_LOCK_FILE,
	]);
	// A history git cannot read is not evidence of never: it grants nothing.
	const locked = log === null || log.trim() !== '';
	lockHistory.set(root, locked);
	return locked;
}

/** Whether every file the group held at `commit` is here as one of that commit's variants. */
export function wholeGroupAt(
	group: SharedCoreGroup,
	target: Target,
	ownerRoot: string,
	commit: string,
): boolean {
	const paths = syncedPathsAt(ownerRoot, commit)?.get(group.name);
	const delivered = deliveredAt(ownerRoot, commit);
	if (!paths || paths.length === 0 || delivered === null) return false;
	const hook = group.hook === undefined ? null : posix.join(group.targetRoot, group.hook);
	return paths.every((path) => {
		const here = join(target.path, path);
		if (!existsSync(here)) return false;
		if (path === hook && hookClaim(group, readShared(here)) !== 'ours') return true;
		return delivered.get(`${group.name}\n${path}`)?.has(hashShared(here)) === true;
	});
}

const standing = runCache<string, boolean>();

/**
 * Whether `baseline` still stands in the owner: its tag peels to the recorded commit, and that
 * commit precedes HEAD. A tag moved, deleted or on another branch, or git failing, does not.
 */
function stands(ownerRoot: string, baseline: Baseline): boolean {
	const key = JSON.stringify([ownerRoot, baseline.tag, baseline.commit]);
	const cached = standing.get(key);
	if (cached !== undefined) return cached;
	const ref = `refs/tags/${baseline.tag}^{commit}`;
	const peeled = git(ownerRoot, ['rev-parse', '--verify', '--quiet', ref]);
	const result =
		peeled?.trim() === baseline.commit &&
		git(ownerRoot, ['merge-base', '--is-ancestor', baseline.commit, 'HEAD']) !== null;
	standing.set(key, result);
	return result;
}

/** Whether `target`'s group is wholly `baseline`'s release, which still stands in the owner. */
export function atBaseline(
	group: SharedCoreGroup,
	target: Target,
	ownerRoot: string,
	baseline: Baseline,
): boolean {
	return stands(ownerRoot, baseline) && wholeGroupAt(group, target, ownerRoot, baseline.commit);
}

/**
 * The group's drift in a lockless, never-delivered repository, as behind where the header allows.
 * `baselines` is this fleet root's, read once for the run.
 */
export function locklessBehind(
	group: SharedCoreGroup,
	target: Target,
	ownerRoot: string,
	findings: Finding[],
	baselines: Baselines,
): Finding[] {
	const baseline = baselineFor(baselines, target.directory, group.name);
	if (baseline === null) return findings;
	const release = `${baseline.tag} (${baseline.commit.slice(0, 8)})`;
	const behind = !everLocked(target.path) && atBaseline(group, target, ownerRoot, baseline);
	const paths = behind ? (syncedPathsAt(ownerRoot, baseline.commit)?.get(group.name) ?? []) : [];
	return findings.map((finding): Finding => {
		if (finding.kind !== 'drift' || finding.destination === undefined) return finding;
		const path = relative(target.path, finding.destination).replaceAll('\\', '/');
		if (!paths.includes(path)) {
			return {
				...finding,
				detail: `${finding.detail}; expected to match its baseline ${release}`,
			};
		}
		return {
			...finding,
			detail: `${finding.detail}; matches baseline ${release}, recorded for this lockless repository, so delivery is behind`,
			kind: 'behind',
		};
	});
}
