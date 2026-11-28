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
import {
	existsSync,
	lstatSync,
	mkdirSync,
	readdirSync,
	realpathSync,
	renameSync,
	rmSync,
	statSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';

import { secureSecretPath } from '../../config/secretPermissions.ts';
import {
	currentWindowsSid,
	makeWindowsDirectoryPrivate,
	windowsOwnerSid,
} from '../../config/windowsAccess.ts';
import { logger } from '../../utils/logger.ts';
import { warnWindowsWritableAncestors } from './backupAncestorWarning.ts';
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
 * Refuse a path that is not a plain directory owned by the account the app runs as: a symbolic
 * link, a Windows junction or other reparse point (which lstat reports as a link), a file, or a
 * directory another account owns (its uid on POSIX; its owner SID on Windows, where stat reports
 * no owner). The owner can always rewrite a directory's permissions, so an owner-only ACL is a
 * boundary only under this account's ownership. It only reads, so it runs before any repair.
 *
 * @param path - The backup directory, the staging root or a job folder
 * @throws Error naming the path when it cannot be trusted
 */
function assertTrustedDirectory(path: string): void {
	const stats = lstatSync(path);
	if (stats.isSymbolicLink() || !stats.isDirectory()) {
		throw new Error(
			`Backup staging refused: ${path} is not a plain directory (a link, junction or file)`,
		);
	}
	const owned =
		process.platform === 'win32'
			? windowsOwnerSid(path) === currentWindowsSid()
			: stats.uid === process.getuid?.();
	if (!owned) {
		throw new Error(`Backup staging refused: ${path} is owned by another account`);
	}
}

/**
 * Repair a trusted directory so this account alone can reach it, and confirm it. On Windows that is
 * done and checked by SID (makeWindowsDirectoryPrivate), never by account name. On POSIX,
 * secureSecretPath sets 0o700 and the mode must then read exactly that: secureSecretPath accepts
 * unchanged bits inside the config mount, and backups take no such exception.
 *
 * @param path - A directory that already passed assertTrustedDirectory
 * @throws Error when it cannot be made private
 */
function makePrivate(path: string): void {
	if (process.platform === 'win32') {
		makeWindowsDirectoryPrivate(path);
		return;
	}
	secureSecretPath(path, 'directory');
	if ((statSync(path).mode & 0o777) !== 0o700) {
		throw new Error(`Backup staging refused: ${path} could not be made owner-only`);
	}
}

/** The two facts the POSIX ancestor walk reads from each directory. */
interface AncestorStat {
	mode: number;
	uid: number;
}

/**
 * The first directory, from `start` up to the root, that another account could use to replace
 * what lies under it: one owned by an account other than root or `uid`, or writable by group or
 * others without the sticky bit (a sticky directory such as /tmp lets no one rename another
 * account's entries). Null when every level is safe. This is the same rule as OpenSSH's StrictModes.
 *
 * @param start - The real path of the backup directory's parent
 * @param uid - This process's uid
 * @param statOf - Reads a directory's mode and owner (statSync in production)
 * @returns The first unsafe directory, or null
 */
function findUntrustedAncestor(
	start: string,
	uid: number,
	statOf: (path: string) => AncestorStat,
): null | string {
	let current = start;
	for (;;) {
		const { mode, uid: owner } = statOf(current);
		const replaceable = (mode & 0o022) !== 0 && (mode & 0o1000) === 0;
		if ((owner !== 0 && owner !== uid) || replaceable) return current;
		const parent = dirname(current);
		if (parent === current) return null;
		current = parent;
	}
}

/**
 * On POSIX, refuse a backup directory whose parent chain another account could rewrite: its own
 * permissions cannot stop a writable parent from swapping it out between these checks and the
 * job's writes. The parent is resolved to its real path first, so a link above the directory is
 * judged by where it leads. Windows checks the backup directory itself (owner SID, no link, a
 * DACL of this SID alone) but not its parents: Windows' default ACLs on non-system drives and in
 * the profile's Temp grant other accounts write, so a parent rule would stop every usual layout.
 * DEPLOYMENT.md states the parent requirement there (Steward #70328, #70336; Roger #70333), and
 * each such parent is logged once per run instead of refused (Morticia #70345).
 *
 * @param backupDir - The configured backup directory
 * @throws Error naming the first unsafe ancestor
 */
function assertTrustedAncestors(backupDir: string): void {
	if (process.platform === 'win32') {
		warnWindowsWritableAncestors(realpathSync(dirname(backupDir)), currentWindowsSid());
		return;
	}
	const uid = process.getuid?.();
	if (uid === undefined) return;
	const unsafe = findUntrustedAncestor(realpathSync(dirname(backupDir)), uid, statSync);
	if (unsafe) {
		throw new Error(
			`Backup staging refused: ${unsafe}, above the backup directory, can be changed by another account`,
		);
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
 * Refuse a backup directory reached through a link anywhere in its path: its real path must equal
 * the configured one (case-insensitive on Windows). Every later step re-resolves the configured
 * path, so a link in it could point the job somewhere else between steps; refusing indirect paths
 * keeps one path for the whole job (Roger #70376, Steward #70377).
 *
 * @param backupDir - The configured backup directory, already created
 * @throws Error naming both paths when they differ
 */
function assertDirectPath(backupDir: string): void {
	const configured = resolve(backupDir);
	const real = realpathSync.native(configured);
	const same =
		process.platform === 'win32'
			? real.toLowerCase() === configured.toLowerCase()
			: real === configured;
	if (!same) {
		throw new Error(
			`Backup staging refused: ${configured} is reached through a link (its real path is ${real}); set the backup location to the real path`,
		);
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

export {
	assertTrustedDirectory,
	findUntrustedAncestor,
	openStagingArea,
	openStagingAreaIn,
	STAGING_DIRNAME,
};
export type { StagingArea };
