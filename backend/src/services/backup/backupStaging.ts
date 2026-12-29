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

import { logger } from '../../utils/logger.ts';
import { getBackupDirectory } from './backupLifecycleService.ts';
import {
	assertDirectPath,
	assertTrustedAncestors,
	assertTrustedDirectory,
	makePrivate,
} from './backupStagingPaths.ts';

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
 * Open an owner-only working folder for one backup, restore or re-encryption job, in the
 * configured backup directory.
 *
 * @returns The job's staging area
 * @throws Error when the backup directory or staging folders cannot be secured or trusted
 */
function openStagingArea(): StagingArea {
	return openStagingAreaIn(getBackupDirectory());
}

/**
 * Open an owner-only working folder for one job in `backupDir`.
 *
 * The backup directory must be reached without any link (its real path is the configured one),
 * and on POSIX its parent chain must be one no other account can rewrite.
 * The backup directory, the staging root's parent, must be a plain directory this account
 * owns (checked before anything is repaired, so a link is never followed), and is then made
 * owner-only: permissions on `.staging` alone do not stop another user who can write the parent from
 * replacing it between these checks and the job's writes. Then the staging root and the job folder
 * are created owner-only (0o700) and each must be this user's plain directory, never a link or
 * junction. Any step that cannot be made trustworthy throws before a byte is written. Leftovers
 * from jobs that never finished are swept before the new folder is made.
 *
 * @param backupDir - The backup directory (the configured one, or the container probe's)
 * @returns The job's staging area
 * @throws Error when the backup directory or staging folders cannot be secured or trusted
 */
function openStagingAreaIn(backupDir: string): StagingArea {
	assertDirectPath(backupDir);
	assertTrustedAncestors(backupDir);
	assertTrustedDirectory(backupDir);
	makePrivate(backupDir);
	const root = join(backupDir, STAGING_DIRNAME);
	if (!existsSync(root)) mkdirSync(root, { mode: 0o700 });
	assertTrustedDirectory(root);
	makePrivate(root);
	sweepLeftoverJobs(root);
	const dir = join(root, `${String(process.pid)}-${randomUUID()}`);
	mkdirSync(dir, { mode: 0o700 });
	assertTrustedDirectory(dir);
	liveJobs.add(dir);
	return {
		dispose: () => {
			// The job is over either way: a folder that can't be removed now is swept by the next job.
			liveJobs.delete(dir);
			try {
				rmSync(dir, { force: true, recursive: true });
			} catch (err) {
				// Runs in a finally, so it must not replace the job's own outcome. The folder is
				// owner-only and outside the archive listing, but it may hold plaintext: say so loudly.
				logger.error(
					{ dir, error: err instanceof Error ? err.message : 'Unknown error' },
					'Could not remove a backup staging folder; it may hold plaintext database bytes. The next backup or restore tries again',
				);
			}
		},
		path: (name) => join(dir, name),
		publish: (stagedPath, finalName) => {
			const finalPath = join(backupDir, finalName);
			// A rename would replace an existing archive without a word.
			if (existsSync(finalPath)) {
				throw new Error(`${finalName} already exists in the backup directory; it was kept`);
			}
			renameSync(stagedPath, finalPath);
			return finalPath;
		},
	};
}

export { assertTrustedDirectory, findUntrustedAncestor } from './backupStagingPaths.ts';
export { openStagingArea, openStagingAreaIn, STAGING_DIRNAME };
export type { StagingArea };
