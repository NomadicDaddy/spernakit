/**
 * Path trust checks for the backup staging area (backupStaging.ts): the backup directory must be
 * reached without a link, its parent chain must be one no other account can rewrite (POSIX), and
 * each staging directory must be a plain directory this account owns, made owner-only.
 *
 * @module backupStagingPaths
 */

import { lstatSync, realpathSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

import { secureSecretPath } from '../../config/secretPermissions.ts';
import { makeWindowsPathPrivate, windowsOwnerSid } from '../../config/windowsAccess.ts';
import { currentWindowsSid } from '../../config/windowsPrograms.ts';
import { warnWindowsWritableAncestors } from './backupAncestorWarning.ts';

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
 * done and checked by SID (makeWindowsPathPrivate), never by account name. On POSIX,
 * secureSecretPath sets 0o700 and the mode must then read exactly that: secureSecretPath accepts
 * unchanged bits inside the config mount, and backups take no such exception.
 *
 * @param path - A directory that already passed assertTrustedDirectory
 * @throws Error when it cannot be made private
 */
function makePrivate(path: string): void {
	if (process.platform === 'win32') {
		makeWindowsPathPrivate(path, 'directory');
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

export {
	assertDirectPath,
	assertTrustedAncestors,
	assertTrustedDirectory,
	findUntrustedAncestor,
	makePrivate,
};
