/**
 * Which lockless groups a write left holding the release it delivered, for the record's `released`
 * and `releasing` (released-record.ts; a-release-tag-keeps-lockless-copies-behind, clause 3).
 *
 * Asked of the files on disk after the write, never inferred from what it meant to write: a group
 * is recorded for a target with no lock only when every file the group held at the delivered commit
 * is there, as one of that commit's variants (behind-lockless.ts wholeGroupAt). So a group whose
 * second file was refused or failed records nothing, and keeps whatever the record already said.
 * A linked worktree's release is held under its canonical checkout until a reconcile finds the
 * canonical checkout holding it (pending.ts holds a locked delivery the same way).
 *
 * smokestack owns this file and delivers it with `bun run shared-core:write`. Change it in
 * smokestack; every repository that takes it holds a byte-identical copy.
 */
import { join } from 'node:path';

import type { SharedCoreGroup } from './manifest.ts';
import type { Canonical } from './pending.ts';
import type { ReleaseWrite } from './released-record.ts';
import type { Delivery } from './tag.ts';

import { wholeGroupAt } from './behind-lockless.ts';
import { rootKey } from './deliveries.ts';
import { readLock } from './lock.ts';

/** Whether the checkout at `path` has no lock. An unreadable lock is not "none": it records nothing. */
function lockless(path: string): boolean {
	try {
		return readLock(path) === null;
	} catch {
		return false;
	}
}

/**
 * The releases a write from `delivery`'s tag settled: one per group and lockless target it reached
 * that now holds the whole group at that release. `worktrees` maps linked worktree targets to their
 * canonical checkouts (worktree-record.ts RunRecord).
 */
export function releaseWrites(
	reached: { group: SharedCoreGroup; targets: string[] }[],
	fleetRoot: string,
	ownerRoot: string,
	delivery: Delivery,
	worktrees: Map<string, Canonical>,
): ReleaseWrite[] {
	const release = { commit: delivery.commit, tag: `v${delivery.version}` };
	const writes: ReleaseWrite[] = [];
	for (const { group, targets } of reached) {
		for (const directory of targets) {
			const path = join(fleetRoot, directory);
			if (
				!lockless(path) ||
				!wholeGroupAt(group, { directory, path }, ownerRoot, release.commit)
			) {
				continue;
			}
			const canonical = worktrees.get(directory);
			writes.push(
				canonical === undefined
					? { directory, fleetRootKey: rootKey(fleetRoot), group: group.name, release }
					: {
							directory: canonical.directory,
							fleetRootKey: rootKey(canonical.fleetRoot),
							group: group.name,
							held: { branch: canonical.branch, checkout: path },
							release,
						},
			);
		}
	}
	return writes;
}
