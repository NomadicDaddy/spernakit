/**
 * The exclusive lock every write of the result file takes (result-file.ts): a file beside it,
 * created only if absent and only whole (`create`), that records its holder's identity
 * (result-identity.ts) and a token of its own.
 *
 * A lock is reclaimed only when its holder is checked and gone. Its holder runs, or it cannot be
 * checked (another host, an unreadable start time), or the lock is unreadable (not one this code
 * wrote), and the writer waits, then gives up as a failure to write (the runner reports it and
 * keeps its exit code). It never reclaims a lock it cannot prove abandoned.
 *
 * Only a reclaimer removes a lock that is not its own, and a reclaimer must first create a second
 * file, the reclaim file, the same way; it then reads the lock again and removes it only if it still
 * holds the bytes that were judged abandoned. Two writers that both find the same dead holder cannot
 * both remove a lock, so neither can remove the fresh one the other took. A reclaim file left by a
 * process that died in that instant is never removed here: the writer gives up and names it.
 * A holder removes its own lock only after reading its own token in it.
 *
 * smokestack owns this file and delivers it with `bun run shared-core:write`. Change it in
 * smokestack; every repository that takes it holds a byte-identical copy.
 */
import { randomUUID } from 'node:crypto';
import { linkSync, lstatSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { asIdentity, type Identity, liveness } from './result-identity.ts';

const POLL_MS = 50;
/** How long a writer waits for a lock that is held, or whose holder cannot be checked. */
const LOCK_WAIT_MS = 10_000;

export interface Held {
	release: () => void;
}

function readBytes(path: string): null | string {
	try {
		return readFileSync(path, 'utf8');
	} catch {
		return null; // Removed since, or never there.
	}
}

function holderOf(bytes: string): Identity | null {
	try {
		return asIdentity((JSON.parse(bytes) as { holder?: unknown }).holder);
	} catch {
		return null; // Not a lock this code wrote: `create` never shows a half-written one.
	}
}

/**
 * The folder beside `lock` where whole bytes are written before they are put in place, by the lock
 * (`create`) and by the result file's publish (result-file.ts).
 */
export function stagingOf(lock: string): string {
	return `${lock}.staging`;
}

/**
 * Writes all of `bytes` to a new file of this call's own in the staging folder beside `lock`, and
 * returns its path; the caller puts it in place and removes it. The folder must be a plain one, not
 * a link or junction, and the file is created only if absent, so neither a leftover nor a planted
 * link can carry the bytes anywhere else (Roger #85165). A partial file is removed before it throws.
 */
export function stageWhole(lock: string, bytes: string): string {
	const staging = stagingOf(lock);
	try {
		mkdirSync(staging);
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
	}
	const stat = lstatSync(staging);
	if (stat.isSymbolicLink() || !stat.isDirectory()) {
		throw new Error(`${staging} is not a plain folder; nothing is written through it`);
	}
	const whole = join(staging, `${randomUUID()}.new`);
	try {
		writeFileSync(whole, bytes, { flag: 'wx' });
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code !== 'EEXIST') rmSync(whole, { force: true });
		throw err;
	}
	return whole;
}

/**
 * Creates `path` holding all of `bytes`, only if it is absent; false when it is there already. The
 * bytes are staged whole (`stageWhole`) and then hard-linked as `path`: the link fails if `path`
 * exists, and `path` never exists with less than all of them, so a writer killed at any instant
 * leaves either no file or a whole one (Morticia #84967). What it leaves in the staging folder
 * blocks nothing.
 */
function create(path: string, bytes: string, lock: string): boolean {
	const whole = stageWhole(lock, bytes);
	try {
		linkSync(whole, path);
		return true;
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === 'EEXIST') return false;
		throw err;
	} finally {
		rmSync(whole, { force: true });
	}
}

/** Removes the lock at `lock` if it still holds `stale`, under the reclaim file; true if it did. */
function reclaim(lock: string, stale: string, me: string): boolean {
	const guard = `${lock}.reclaim`;
	if (!create(guard, me, lock)) return false;
	try {
		if (readBytes(lock) !== stale) return false;
		rmSync(lock);
		return true;
	} finally {
		rmSync(guard, { force: true });
	}
}

/**
 * Takes the lock at `lock` for `who`, waiting up to `waitMs`. Throws, naming the lock and what holds
 * it, when it cannot be taken in that time.
 */
export function takeLock(lock: string, who: Identity, waitMs: number = LOCK_WAIT_MS): Held {
	const token = randomUUID();
	const mine = JSON.stringify({ holder: who, token });
	const judged = new Map<string, boolean>();
	const until = Date.now() + waitMs;
	let last = 'nothing';
	for (;;) {
		if (create(lock, mine, lock)) {
			return {
				release: () => {
					if (readBytes(lock) === mine) rmSync(lock, { force: true });
				},
			};
		}
		const bytes = readBytes(lock);
		if (bytes !== null) {
			const holder = holderOf(bytes);
			// One identity check per lock seen: reading a start time starts a process.
			let gone = judged.get(bytes);
			if (gone === undefined) {
				gone = holder !== null && liveness(holder) === 'gone';
				judged.set(bytes, gone);
			}
			if (gone && reclaim(lock, bytes, mine)) continue;
			const reclaiming = gone
				? `, which is gone, and ${lock}.reclaim is in the way (left by a reclaim that ` +
					'did not finish; remove it if no gate runs here)'
				: '';
			last =
				holder === null
					? 'an unreadable lock'
					: `pid ${holder.pid} on ${holder.host}${reclaiming}`;
		}
		if (Date.now() >= until) {
			throw new Error(`could not take ${lock} in ${waitMs / 1000}s: it is held by ${last}`);
		}
		Bun.sleepSync(POLL_MS);
	}
}
