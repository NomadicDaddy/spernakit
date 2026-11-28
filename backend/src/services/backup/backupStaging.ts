/**
 * Owner-only working area for backup, restore and re-encryption intermediates.
 *
 * A raw VACUUM INTO snapshot, a gzip or gunzip output, a decrypted copy and an emergency snapshot
 * are plaintext database bytes. None of them is ever written into the backup directory itself,
 * which the archive listing reads and the operator copies off-host. Each job writes them into its
 * own folder under `<backup directory>/.staging/` and moves only a finished archive into the backup
 * directory, by rename. The backup directory itself is kept owner-only, so no other user can
 * replace a staging entry, and each folder must be a plain directory of this user, checked before
 * any byte is written. The staging root is on the same filesystem as the backup directory, so the
 * rename is atomic, and the listing ignores it because it matches no archive name. Disposing the
 * job removes its folder and everything still in it, on success and on failure alike.
 *
 * @module backupStaging
 */

import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';

import { secureSecretPath } from '../../config/secretPermissions.ts';
import { logger } from '../../utils/logger.ts';
import { getBackupDirectory } from './backupLifecycleService.ts';

/** The staging root's name inside the backup directory; the off-host copy excludes it. */
const STAGING_DIRNAME = '.staging';

interface StagingArea {
	/** Remove this job's folder and anything left in it. Safe to call more than once. */
	dispose: () => void;
	/** A path for `name` inside this job's owner-only folder. */
	path: (name: string) => string;
	/**
	 * Move a finished archive from this job's folder into the backup directory, by rename.
	 *
	 * @param stagedPath - The finished archive inside this job's folder
	 * @param finalName - Its name in the backup directory
	 * @returns The published path
	 */
	publish: (stagedPath: string, finalName: string) => string;
}

/**
 * Refuse a staging path that is not a plain directory of this user: a symbolic link, a Windows
 * junction or other reparse point (which lstat reports as a link), a file, or on POSIX a directory
 * another user owns. Writing through such an entry would put plaintext wherever it points.
 *
 * @param path - The staging root or a job folder, just created or found
 * @throws Error naming the path when it cannot be trusted
 */
function assertOwnPlainDirectory(path: string): void {
	const stats = lstatSync(path);
	if (stats.isSymbolicLink() || !stats.isDirectory()) {
		throw new Error(
			`Backup staging refused: ${path} is not a plain directory (a link, junction or file)`,
		);
	}
	const uid = typeof process.getuid === 'function' ? process.getuid() : undefined;
	if (uid !== undefined && stats.uid !== uid) {
		throw new Error(`Backup staging refused: ${path} is owned by another user`);
	}
}

/** Job folders this process holds open; the sweep never touches them. */
const liveJobs = new Set<string>();

/**
 * Whether a process with this id exists. EPERM means it exists but is not ours to signal.
 *
 * @param pid - The process id a job folder's name records
 * @returns True while that process is running
 */
function isProcessAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (err) {
		return err instanceof Error && 'code' in err && err.code === 'EPERM';
	}
}

/**
 * Remove what jobs that never reached their dispose left in the staging root: a process killed,
 * crashed or powered off mid-job leaves its folder holding raw or decrypted database bytes. A
 * folder is named `<pid>-<uuid>`, and it is kept while this process holds it open or while the
 * process that made it is still running, so an overlapping job is never swept. Anything else in
 * the root is removed. A link is removed as itself, never followed.
 *
 * @param root - The trusted staging root
 */
function sweepLeftoverJobs(root: string): void {
	for (const name of readdirSync(root)) {
		const path = join(root, name);
		if (liveJobs.has(path)) continue;
		const pid = Number(/^(\d+)-/.exec(name)?.[1]);
		if (Number.isInteger(pid) && pid !== process.pid && isProcessAlive(pid)) continue;
		const isFolder = lstatSync(path).isDirectory();
		rmSync(path, { force: true, recursive: isFolder });
		logger.warn({ path }, 'Removed a backup staging leftover from a job that did not finish');
	}
}

/**
 * Open an owner-only working folder for one backup, restore or re-encryption job.
 *
 * The backup directory, the staging root's parent, is repaired owner-only with secureSecretPath
 * first: permissions on `.staging` alone do not stop another user who can write the parent from
 * replacing it between these checks and the job's writes. Then the staging root and the job folder
 * are created owner-only (0o700) and each must be this user's plain directory, never a link or
 * junction. Any step that cannot be made trustworthy throws before a byte is written. Leftovers
 * from jobs that never finished are swept before the new folder is made.
 *
 * @returns The job's staging area
 * @throws Error when the backup directory or staging folders cannot be secured or trusted
 */
function openStagingArea(): StagingArea {
	const backupDir = getBackupDirectory();
	secureSecretPath(backupDir, 'directory');
	const root = join(backupDir, STAGING_DIRNAME);
	if (!existsSync(root)) mkdirSync(root, { mode: 0o700 });
	assertOwnPlainDirectory(root);
	secureSecretPath(root, 'directory');
	sweepLeftoverJobs(root);
	const dir = join(root, `${String(process.pid)}-${randomUUID()}`);
	mkdirSync(dir, { mode: 0o700 });
	assertOwnPlainDirectory(dir);
	liveJobs.add(dir);
	return {
		dispose: () => {
			try {
				rmSync(dir, { force: true, recursive: true });
				liveJobs.delete(dir);
			} catch (err) {
				// Runs in a finally, so it must not replace the job's own outcome. The folder is
				// owner-only and outside the archive listing, but it may hold plaintext: say so loudly.
				logger.error(
					{ dir, error: err instanceof Error ? err.message : 'Unknown error' },
					'Could not remove a backup staging folder; it may hold plaintext database bytes',
				);
			}
		},
		path: (name) => join(dir, name),
		publish: (stagedPath, finalName) => {
			const finalPath = join(backupDir, finalName);
			renameSync(stagedPath, finalPath);
			return finalPath;
		},
	};
}

export { openStagingArea, STAGING_DIRNAME };
export type { StagingArea };
