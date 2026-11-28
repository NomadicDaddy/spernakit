/**
 * Direct-path and whole-DACL cases for test-backup-staging (Roger #70376, Steward #70377).
 * 17. A backup directory whose path runs through a link above it (a junction on Windows, a
 *     symlink on POSIX) is refused as reached through a link, and nothing is staged in the folder
 *     the link leads to. The configured directory itself is a plain folder there, so only the
 *     real-path comparison can catch it.
 * 18. The private-DACL check accounts for every entry, through SDDL samples: this account alone,
 *     protected, passes. An extra account, a missing protection flag, an empty DACL, or a
 *     conditional entry the parser cannot classify is refused, the last one naming that reason.
 */
import { existsSync, mkdirSync, rmSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';

import { getConfig } from '../../backend/src/config/configLoader.ts';
import { verifyPrivateDacl } from '../../backend/src/config/windowsDaclParse.ts';
import { createBackup } from '../../backend/src/services/backup/backupCore.ts';

interface PathContext {
	assert: (condition: boolean, message: string) => void;
	backupDir: string;
	tmp: string;
}

/** 17. A link above the configured directory is refused. */
async function linkedParentRefusal(ctx: PathContext): Promise<void> {
	const config = getConfig();
	const realParent = join(ctx.tmp, 'real-parent');
	const linkParent = join(ctx.tmp, 'link-parent');
	mkdirSync(join(realParent, 'backups'), { recursive: true });
	symlinkSync(realParent, linkParent, process.platform === 'win32' ? 'junction' : 'dir');
	config.database.backup.location = join(linkParent, 'backups');
	try {
		const result = await createBackup();
		ctx.assert(
			!result.success && result.error?.includes('is reached through a link') === true,
			`17: a backup directory under a linked parent is refused, got ${String(result.error)}`,
		);
		ctx.assert(!existsSync(join(realParent, 'backups', '.staging')), '17: nothing was staged');
	} finally {
		config.database.backup.location = ctx.backupDir;
		rmSync(linkParent);
	}
}

function refusal(run: () => void): null | string {
	try {
		run();
		return null;
	} catch (err) {
		return err instanceof Error ? err.message : String(err);
	}
}

/** 18. Every DACL entry is accounted for. */
function wholeDaclRule(ctx: PathContext): void {
	const self = 'S-1-5-21-1-2-3-1001';
	const other = 'S-1-5-21-9-9-9-1500';
	const cases: [string, string, null | string][] = [
		['this account alone, protected', `D:P(A;OICI;FA;;;${self})`, null],
		['an extra account', `D:P(A;OICI;FA;;;${self})(A;;FR;;;${other})`, 'remains broader'],
		['no protection flag', `D:(A;OICI;FA;;;${self})`, 'remains broader'],
		['an empty DACL', 'D:P', 'remains broader'],
		[
			'a conditional entry',
			`D:P(A;OICI;FA;;;${self})(XA;;FA;;;${other};(@User.dept=="x"))`,
			'cannot classify',
		],
	];
	for (const [label, sddl, expected] of cases) {
		const error = refusal(() => verifyPrivateDacl(sddl, self, 'C:\\probe'));
		const ok = expected === null ? error === null : error?.includes(expected) === true;
		ctx.assert(ok, `18: ${label} expected ${String(expected)}, got ${String(error)}`);
	}
}

/** Cases 17 and 18. */
export async function pathCases(ctx: PathContext): Promise<void> {
	await linkedParentRefusal(ctx);
	wholeDaclRule(ctx);
}
