/**
 * Review-fix cases for test-backup-staging (Roger #70210).
 * 4b. The emergency archive a restore publishes is a complete copy of the database as it was
 *     before the restore: decrypted and gunzipped, it holds the rows the restore replaced.
 * 8. A `.staging` replaced by a link or junction to another folder is refused before anything is
 *    written there. The backup fails naming it, the other folder stays empty and no archive appears.
 * 9. A restore whose recovery copy cannot be kept (here, encryption fails because the key is
 *    gone) stops before the swap. The live rows are unchanged, nothing is left in staging and no
 *    emergency file appears. So a rollback that fails afterwards can never be left without one.
 */
import { Database } from 'bun:sqlite';
import { existsSync, mkdirSync, readdirSync, rmSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';

import { getConfig } from '../../backend/src/config/configLoader.ts';
import { decompressBackupFile } from '../../backend/src/services/backup/backupCompressionService.ts';
import { createBackup, restoreFromBackup } from '../../backend/src/services/backup/backupCore.ts';
import { decryptBackupFile } from '../../backend/src/services/backup/backupEncryptionService.ts';
import { recordNames } from './backup-staging-probe.ts';

interface RecoveryContext {
	addUser: (name: string) => void;
	assert: (condition: boolean, message: string) => void;
	backupDir: string;
	emails: () => string[];
	stagedLeft: () => string[];
	stagingRoot: string;
	tmp: string;
}

/** 4b. Open the published emergency archive and check it holds `email`. */
export async function checkEmergencyCopy(
	ctx: RecoveryContext,
	name: string,
	email: string,
): Promise<void> {
	const work = join(ctx.tmp, 'emergency-check');
	mkdirSync(work);
	const decrypted = join(work, 'decrypted.gz');
	const raw = join(work, 'raw.db');
	await decryptBackupFile(join(ctx.backupDir, name), decrypted);
	await decompressBackupFile(decrypted, raw);
	const db = new Database(raw, { readonly: true });
	try {
		const rows = db.query('SELECT email FROM users').all() as { email: string }[];
		ctx.assert(
			rows.some((row) => row.email === email),
			`4b: the emergency archive holds the replaced rows, got ${rows.map((r) => r.email).join(',')}`,
		);
	} finally {
		db.close();
	}
	rmSync(work, { force: true, recursive: true });
}

/** 8. A linked `.staging` is refused before any byte reaches its target. */
export async function linkRefusal(ctx: RecoveryContext): Promise<void> {
	const elsewhere = join(ctx.tmp, 'elsewhere');
	mkdirSync(elsewhere);
	rmSync(ctx.stagingRoot, { force: true, recursive: true });
	symlinkSync(elsewhere, ctx.stagingRoot, process.platform === 'win32' ? 'junction' : 'dir');
	const before = readdirSync(ctx.backupDir).sort().join(',');
	// Watched during the job: a cleanup that removes what it wrote would hide it afterwards.
	const throughLink = recordNames(elsewhere);
	const linked = await createBackup();
	const seen = await throughLink.stop();
	ctx.assert(
		!linked.success && linked.error?.includes('not a plain directory') === true,
		`8: a linked staging root is refused, got ${String(linked.error)}`,
	);
	ctx.assert(seen.length === 0, `8: nothing was written through the link, saw ${seen.join(',')}`);
	ctx.assert(readdirSync(ctx.backupDir).sort().join(',') === before, '8: no archive appeared');
	// Removes the link itself, never what it points at.
	rmSync(ctx.stagingRoot);
	ctx.assert(existsSync(elsewhere), '8: the link target is left alone');
}

/** 9. No recovery copy, no swap. */
export async function unkeepableRecovery(ctx: RecoveryContext): Promise<void> {
	const config = getConfig();
	const { security } = config;
	const key = security.backupEncryptionKey;
	config.database.backup.encrypt = false;
	const plain = await createBackup();
	config.database.backup.encrypt = true;
	ctx.assert(
		plain.success,
		`9: a compressed-only archive to restore from, got ${String(plain.error)}`,
	);

	ctx.addUser('pending');
	const before = readdirSync(ctx.backupDir).sort().join(',');
	Reflect.deleteProperty(security, 'backupEncryptionKey');
	try {
		const refused = await restoreFromBackup(plain.backupPath ?? '');
		ctx.assert(
			!refused.success && refused.error?.includes('No restore was started') === true,
			`9: the restore stops before the swap, got ${String(refused.error)}`,
		);
	} finally {
		security.backupEncryptionKey = key;
	}
	ctx.assert(ctx.emails().includes('pending@example.com'), '9: the live rows are unchanged');
	ctx.assert(ctx.stagedLeft().length === 0, '9: nothing is left in staging');
	ctx.assert(
		readdirSync(ctx.backupDir).sort().join(',') === before,
		'9: no emergency file appeared',
	);
	if (plain.backupPath) rmSync(plain.backupPath);
}
