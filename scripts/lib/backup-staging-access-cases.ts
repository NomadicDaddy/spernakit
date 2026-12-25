/**
 * Access-by-SID and parent-chain cases for test-backup-staging (Roger #70319, Morticia #70345).
 * 14. Windows only: after a backup into a directory that first granted Everyone full control, the
 *     backup directory and the staging root each have a protected DACL whose every entry is this
 *     account's SID. The DACL is read through `icacls /save` (SDDL), not through the FFI code under
 *     test, and the SID through System32's whoami.exe.
 * 15. The POSIX ancestor rule, on any platform, through fake directory stats: root- and own-owned
 *     0755 levels pass; a sticky world-writable level (/tmp) passes; a world-writable level without
 *     the sticky bit, or a level another account owns, is named as the first unsafe ancestor.
 * 16. The Windows parent warning (Morticia #70345), from SDDL samples: allow entries that let
 *     another account add, delete or rewrite are named; read-only, inherit-only and deny entries,
 *     and this account, SYSTEM and Administrators, are not.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { buildOsChildEnv, system32Program } from '../../backend/src/config/configSecrets.ts';
import { findWindowsWriteGrants } from '../../backend/src/services/backup/backupAncestorWarning.ts';
import { createBackup } from '../../backend/src/services/backup/backupCore.ts';
import { findUntrustedAncestor } from '../../backend/src/services/backup/backupStaging.ts';

interface AccessContext {
	assert: (condition: boolean, message: string) => void;
	backupDir: string;
	stagingRoot: string;
	tmp: string;
}

const ALIASES: Readonly<Record<string, string>> = {
	AU: 'S-1-5-11',
	BA: 'S-1-5-32-544',
	BU: 'S-1-5-32-545',
	CO: 'S-1-3-0',
	SY: 'S-1-5-18',
	WD: 'S-1-1-0',
};

function run(command: string, args: string[]): string {
	const result = spawnSync(command, args, {
		encoding: 'utf8',
		env: buildOsChildEnv(),
		windowsHide: true,
	});
	if (result.status !== 0) throw new Error(`${command} exited ${String(result.status)}`);
	return result.stdout;
}

/** The protection flag and ACE SIDs of `path`, from `icacls /save`'s SDDL. */
function savedDacl(
	ctx: Pick<AccessContext, 'tmp'>,
	path: string,
): { protected: boolean; sids: string[] } {
	const out = join(ctx.tmp, 'acl-save.txt');
	run(system32Program('icacls.exe'), [path, '/save', out]);
	const sddl = new TextDecoder('utf-16le').decode(readFileSync(out)).split(/\r?\n/)[1] ?? '';
	const sids = [...sddl.matchAll(/\([^;()]*;[^;()]*;[^;()]*;[^;()]*;[^;()]*;([^;()]+)\)/g)].map(
		(ace) => ALIASES[ace[1] ?? ''] ?? ace[1] ?? '',
	);
	return { protected: /^D:[A-Z]*P/.test(sddl), sids };
}

/** The accounts `path` lets in when that isn't this account's SID alone, or null when it is. */
export function windowsAccessProblem(ctx: Pick<AccessContext, 'tmp'>, path: string): null | string {
	const whoami = system32Program('whoami.exe');
	const mine = /"(S-1-[\d-]+)"\s*$/.exec(run(whoami, ['/user', '/fo', 'csv', '/nh']).trim())?.[1];
	const dacl = savedDacl(ctx, path);
	const alone = dacl.protected && dacl.sids.length > 0 && dacl.sids.every((sid) => sid === mine);
	return alone ? null : `${dacl.protected ? 'protected' : 'inherited'} ${dacl.sids.join(',')}`;
}

/** 14. Backup access is this account's SID alone. */
async function sidOnlyAccess(ctx: AccessContext): Promise<void> {
	if (process.platform !== 'win32') return;
	const backup = await createBackup();
	ctx.assert(backup.success, `14: the backup runs, got ${String(backup.error)}`);
	for (const [label, path] of [
		['backup directory', ctx.backupDir],
		['staging root', ctx.stagingRoot],
	] as const) {
		const problem = windowsAccessProblem(ctx, path);
		ctx.assert(
			problem === null,
			`14: the ${label} DACL is this account's SID alone, got ${String(problem)}`,
		);
	}
}

/** 15. The ancestor rule, through fake stats. */
function ancestorRule(ctx: AccessContext): void {
	const uid = 1000;
	const tree: Record<string, { mode: number; uid: number }> = {
		'/': { mode: 0o40755, uid: 0 },
		'/srv': { mode: 0o40755, uid: 0 },
		'/srv/app': { mode: 0o40755, uid },
		'/srv/open': { mode: 0o40777, uid: 0 },
		'/srv/theirs': { mode: 0o40755, uid: 2000 },
		'/tmp': { mode: 0o41777, uid: 0 },
	};
	const statOf = (path: string): { mode: number; uid: number } => {
		const entry = tree[path];
		if (!entry) throw new Error(`no fake stat for ${path}`);
		return entry;
	};
	const cases: [string, null | string][] = [
		['/srv/app', null],
		['/tmp', null],
		['/srv/open', '/srv/open'],
		['/srv/theirs', '/srv/theirs'],
	];
	for (const [start, expected] of cases) {
		const found = findUntrustedAncestor(start, uid, statOf);
		ctx.assert(
			found === expected,
			`15: from ${start} expected ${String(expected)}, got ${String(found)}`,
		);
	}
}

/** 16. Which parent ACEs the Windows warning names, from SDDL samples. */
function windowsWriteGrantRule(ctx: AccessContext): void {
	const self = 'S-1-5-21-1-2-3-1001';
	const other = 'S-1-5-21-9-9-9-1500';
	const cases: [string, string, string[], number][] = [
		[
			'inherited Modify for Authenticated Users',
			'D:AI(A;OICIID;0x1301bf;;;AU)',
			['S-1-5-11'],
			0,
		],
		['an account granted full control', `D:(A;OICI;FA;;;${other})`, [other], 0],
		['delete-child alone', `D:(A;;DT;;;${other})`, [other], 0],
		['read and execute only', 'D:(A;OICI;0x1200a9;;;BU)', [], 0],
		['inherit-only for CREATOR OWNER', 'D:(A;OICIIO;GA;;;CO)', [], 0],
		['a deny entry', `D:(D;;FA;;;${other})`, [], 0],
		[
			'this account, SYSTEM and Administrators',
			`D:(A;;FA;;;${self})(A;;FA;;;SY)(A;;FA;;;BA)`,
			[],
			0,
		],
		['a conditional entry, unverified', `D:(XA;;FA;;;${other};(@User.dept=="x"))`, [], 1],
	];
	for (const [label, sddl, accounts, unclassified] of cases) {
		const found = findWindowsWriteGrants(sddl, self);
		ctx.assert(
			found.accounts.join(',') === accounts.join(',') && found.unclassified === unclassified,
			`16: ${label} expected [${accounts.join(',')}] and ${String(unclassified)} unclassified, got [${found.accounts.join(',')}] and ${String(found.unclassified)}`,
		);
	}
}

/** Cases 14, 15 and 16. */
export async function accessCases(ctx: AccessContext): Promise<void> {
	await sidOnlyAccess(ctx);
	ancestorRule(ctx);
	windowsWriteGrantRule(ctx);
}
