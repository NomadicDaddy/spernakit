/**
 * Vendored material whose revision and file list come from a delivery lock rather than the record.
 *
 * Smokestack's gate scripts are delivered into scripts/smokestack/ by their owner and pinned by
 * checksum in scripts/smokestack/smokestack.lock. Each repository takes deliveries on its own
 * schedule, so a revision and file list written into the template's licence record would be wrong
 * in every repository the moment a new delivery lands there. The record therefore names the lock,
 * and the revision, version and paths are read from that repository's own lock at generation time
 * (Phillip, Yes #73679 on #73640; design Steward #73915).
 */
import { join } from 'node:path';

import { byCodepoint } from '../../smokestack/lib/license-core/order.ts';

export const SMOKESTACK_LOCK = 'scripts/smokestack/smokestack.lock';

interface DeliveryLock {
	commit?: unknown;
	groups?: Record<string, { files?: Record<string, unknown> }>;
	owner?: unknown;
	version?: unknown;
}

/** What a lock-backed record row carries, before the lock fills in the rest. */
export interface LockRow {
	copyright: string;
	licenseFile: string;
	localModificationPolicy: string;
	lockFile: string;
	name: string;
	spdx: string;
}

/** The fields a lock supplies for its material. */
export interface LockDelivery {
	deliveredVersion: string;
	includedPaths: string[];
	upstreamRevision: string;
}

/**
 * Read a delivery lock and return its revision, version and delivered paths.
 *
 * @param root - The repository root
 * @param row - The record row naming the lock
 * @param recordPath - The record's path, for error messages
 * @returns The lock's delivery
 * @throws Error when the lock is missing, malformed, or owned by something other than the row
 */
export async function readLockDelivery(
	root: string,
	row: LockRow,
	recordPath: string,
): Promise<LockDelivery> {
	const file = Bun.file(join(root, row.lockFile));
	if (!(await file.exists())) {
		throw new Error(`${recordPath}: ${row.name} names ${row.lockFile}, which does not exist.`);
	}
	const lock = (await file.json()) as DeliveryLock;
	if (lock.owner !== row.name) {
		throw new Error(
			`${recordPath}: ${row.lockFile} is owned by ${String(lock.owner)}, not ${row.name}.`,
		);
	}
	if (typeof lock.commit !== 'string' || !/^[0-9a-f]{40}$/.test(lock.commit)) {
		throw new Error(`${row.lockFile}: commit must be a full lowercase Git commit SHA.`);
	}
	if (typeof lock.version !== 'string' || lock.version.trim() === '') {
		throw new Error(`${row.lockFile}: version must be a non-empty string.`);
	}
	const paths = Object.values(lock.groups ?? {}).flatMap((group) =>
		Object.keys(group.files ?? {}),
	);
	if (paths.length === 0) throw new Error(`${row.lockFile}: lists no delivered files.`);
	return {
		deliveredVersion: lock.version,
		includedPaths: [...new Set(paths)].sort(byCodepoint),
		upstreamRevision: lock.commit,
	};
}

/**
 * Refuse a repository that carries a smokestack delivery the licence record does not attribute.
 *
 * @param root - The repository root
 * @param lockFiles - The lock files the record's rows name
 * @param recordPath - The record's path, for error messages
 * @throws Error when scripts/smokestack/smokestack.lock exists and no row names it
 */
export async function assertSmokestackAttributed(
	root: string,
	lockFiles: string[],
	recordPath: string,
): Promise<void> {
	if (!(await Bun.file(join(root, SMOKESTACK_LOCK)).exists())) return;
	if (lockFiles.includes(SMOKESTACK_LOCK)) return;
	throw new Error(
		`${recordPath}: ${SMOKESTACK_LOCK} delivers smokestack material, but no material names it ` +
			'as its lockFile, so its files carry no licence record.',
	);
}
