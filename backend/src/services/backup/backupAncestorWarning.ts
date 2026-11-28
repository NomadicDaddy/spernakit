/**
 * Windows: report, without refusing, a folder above the backup directory that lets another account
 * write to it or delete from it (Morticia #70345, on Steward's choice B, #70328 and #70336).
 *
 * Windows enforces the backup directory itself but not its parents, because the default ACLs on
 * non-system drives and in the profile's Temp grant other accounts Modify. Such a parent could
 * swap the backup directory out, so the condition is logged once per run as an advisory, naming
 * the folder and each account, with the text DEPLOYMENT.md gives. Entries the parser cannot
 * classify are reported as unverified, not silently skipped (Roger #70376).
 *
 * @module backupAncestorWarning
 */

import { dirname } from 'node:path';

import { windowsDaclSddl } from '../../config/windowsAccess.ts';
import { parseDacl } from '../../config/windowsDaclParse.ts';
import { logger } from '../../utils/logger.ts';

/** Accounts a parent may grant write to: this account, SYSTEM, Administrators, TrustedInstaller. */
const TRUSTED_WRITERS = [
	'S-1-5-18',
	'S-1-5-32-544',
	'S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464',
];

/**
 * The access bits that let an account replace a folder's entries: add a file or subfolder, delete
 * a child, delete, change the DACL or owner, generic write, generic all.
 */
const REPLACING_RIGHTS = 0x2 | 0x4 | 0x40 | 0x10000 | 0x40000 | 0x80000 | 0x40000000 | 0x10000000;

/** SDDL's two-letter access rights, as masks. An unknown pair counts as replacing. */
const RIGHT_LETTERS: Readonly<Record<string, number>> = {
	CC: 0x1,
	CR: 0x100,
	DC: 0x2,
	DT: 0x40,
	FA: 0x1f01ff,
	FR: 0x120089,
	FW: 0x120116,
	FX: 0x1200a0,
	GA: 0x10000000,
	GR: 0x80000000,
	GW: 0x40000000,
	GX: 0x20000000,
	LC: 0x4,
	LO: 0x80,
	RC: 0x20000,
	RP: 0x10,
	SD: 0x10000,
	SW: 0x8,
	WD: 0x40000,
	WO: 0x80000,
	WP: 0x20,
};

function rightsMask(rights: string): number {
	if (/^0x[0-9a-f]+$/i.test(rights)) return Number.parseInt(rights, 16);
	let mask = 0;
	for (let at = 0; at < rights.length; at += 2) {
		mask |= RIGHT_LETTERS[rights.slice(at, at + 2)] ?? REPLACING_RIGHTS;
	}
	return mask;
}

/**
 * The accounts, other than `self` and the trusted writers, that a DACL lets add, delete or rewrite
 * entries in the folder itself, and how many entries could not be classified at all (a
 * conditional or object entry, for example), whose access is therefore unverified. Deny entries,
 * inherit-only entries (they apply only to children) and entries without replacing rights are
 * ignored.
 *
 * @param sddl - The folder's DACL as SDDL
 * @param self - This account's SID
 * @returns Each such account's SID, once, and the count of unclassified entries
 */
function findWindowsWriteGrants(
	sddl: string,
	self: string,
): { accounts: string[]; unclassified: number } {
	const dacl = parseDacl(sddl);
	const found = new Set<string>();
	for (const entry of dacl.entries) {
		if (!grantsReplace(entry.type, entry.flags, entry.rights)) continue;
		if (entry.sid !== self && !TRUSTED_WRITERS.includes(entry.sid)) found.add(entry.sid);
	}
	return { accounts: [...found], unclassified: dacl.unclassified.length };
}

/**
 * Whether one ACE lets its account replace entries in the folder itself: an allow entry that is
 * not inherit-only and carries a replacing right.
 *
 * @param type - The ACE type (`A` allow, `D` deny)
 * @param flags - The ACE flags, such as `OICIID`
 * @param rights - The access rights, as letters or a hex mask
 * @returns True when the entry grants replacement
 */
function grantsReplace(type: string, flags: string, rights: string): boolean {
	if (type !== 'A' || flags.includes('IO')) return false;
	return (rightsMask(rights) & REPLACING_RIGHTS) !== 0;
}

/** Folders already checked this run, so each is named once. */
const reported = new Set<string>();

/** The advisory label every parent warning carries: scope B enforces no Windows parent. */
const ADVISORY = 'Advisory (Windows does not enforce parent folders):';

/**
 * Warn about one folder. This only reports: a DACL that cannot be read is itself a warning, never a
 * refusal.
 *
 * @param folder - A parent of the backup directory
 * @param self - This account's SID
 */
function reportFolder(folder: string, self: string): void {
	let grants: { accounts: string[]; unclassified: number };
	try {
		grants = findWindowsWriteGrants(windowsDaclSddl(folder), self);
	} catch (err) {
		logger.warn(
			{ error: err instanceof Error ? err.message : 'Unknown error', folder },
			`${ADVISORY} could not read the permissions of a folder above the backup directory`,
		);
		return;
	}
	if (grants.accounts.length > 0) {
		logger.warn(
			{ accounts: grants.accounts, folder },
			`${ADVISORY} a folder above the backup directory lets other accounts change it; move the backup directory under a folder only this account can write`,
		);
	}
	if (grants.unclassified > 0) {
		logger.warn(
			{ folder, unclassified: grants.unclassified },
			`${ADVISORY} a folder above the backup directory has access entries this check cannot classify, so its write access is unverified`,
		);
	}
}

/**
 * Log, once per run for each folder, every folder from `parent` up to the root that another
 * account can write.
 *
 * @param parent - The real path of the backup directory's parent
 * @param self - This account's SID
 */
function warnWindowsWritableAncestors(parent: string, self: string): void {
	for (let current = parent; ; current = dirname(current)) {
		if (!reported.has(current)) {
			reported.add(current);
			reportFolder(current, self);
		}
		if (dirname(current) === current) return;
	}
}

export { findWindowsWriteGrants, warnWindowsWritableAncestors };
