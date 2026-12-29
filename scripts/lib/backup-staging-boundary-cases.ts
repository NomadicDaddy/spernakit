/**
 * Boundary and recovery-source cases for test-backup-staging (Roger #70289).
 * 11. A backup directory configured as a link or junction is refused before anything repairs it:
 *     the backup fails naming it, and the folder it points at keeps its broad permissions. The
 *     owner check refuses a directory another account owns (a system directory, read only) and
 *     accepts this account's own.
 * 12. Committed data still in the WAL survives a refused restore. With the live connection inside
 *     a transaction, VACUUM INTO cannot take the consistent snapshot, and the restore stops before
 *     the swap instead of falling back to a copy of the main file that would miss that data.
 * 13. A rollback whose source is missing throws instead of reading as success, and leaves the live
 *     file as it was.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';

import { getConfig } from '../../backend/src/config/configLoader.ts';
import { createBackup, restoreFromBackup } from '../../backend/src/services/backup/backupCore.ts';
import { listBackups } from '../../backend/src/services/backup/backupLifecycleService.ts';
import { rollbackFromEmergency } from '../../backend/src/services/backup/backupRestoreHelpers.ts';
import { assertTrustedDirectory } from '../../backend/src/services/backup/backupStaging.ts';
import { getRawClient } from '../../backend/src/services/database-admin/rawClient.ts';
import { exportCases } from './backup-export-cases.ts';
import { interruptionCases } from './backup-interruption-cases.ts';
import { nameCases } from './backup-name-cases.ts';
import { replacementCases } from './backup-replacement-cases.ts';
import { signOutCases } from './backup-sign-out-cases.ts';
import { accessCases } from './backup-staging-access-cases.ts';
import { pathCases } from './backup-staging-path-cases.ts';
import { isOwnerOnly, makePermissive } from './backup-staging-probe.ts';
import {
	leftoverSweep,
	linkRefusal,
	type RecoveryContext,
	unkeepableRecovery,
} from './backup-staging-recovery-cases.ts';
import { rollbackWording, tablesAfterRestore } from './backup-staging-rollback-cases.ts';

interface BoundaryContext extends RecoveryContext {
	dbPath: string;
}

async function refusal(run: () => Promise<void> | void): Promise<null | string> {
	try {
		await run();
		return null;
	} catch (err) {
		return err instanceof Error ? err.message : String(err);
	}
}

/** 11. The configured backup directory is checked before it is repaired. */
async function configuredParentCases(ctx: BoundaryContext): Promise<void> {
	const config = getConfig();
	const target = join(ctx.tmp, 'redirected-backups');
	const linked = join(ctx.tmp, 'linked-backups');
	mkdirSync(target);
	makePermissive(target);
	symlinkSync(target, linked, process.platform === 'win32' ? 'junction' : 'dir');
	config.database.backup.location = linked;
	try {
		const result = await createBackup();
		ctx.assert(
			!result.success && result.error?.includes('is reached through a link') === true,
			`11: a linked backup directory is refused, got ${String(result.error)}`,
		);
		ctx.assert(!isOwnerOnly(target), '11: the folder it points at was not repaired');
		ctx.assert(!existsSync(join(target, '.staging')), '11: nothing was staged through it');
	} finally {
		config.database.backup.location = ctx.backupDir;
		rmSync(linked);
	}

	const system = process.platform === 'win32' ? (process.env.SystemRoot ?? 'C:\\Windows') : '/';
	const foreign = await refusal(() => assertTrustedDirectory(system));
	ctx.assert(
		foreign?.includes('owned by another account') === true,
		`11: a directory another account owns is refused, got ${String(foreign)}`,
	);
	ctx.assert(
		(await refusal(() => assertTrustedDirectory(ctx.backupDir))) === null,
		'11: our own is trusted',
	);
}

/** 12. No consistent snapshot, no swap: committed WAL data stays. */
async function walSnapshotRefusal(ctx: BoundaryContext, archive: string): Promise<void> {
	ctx.addUser('in-wal');
	const wal = `${ctx.dbPath}-wal`;
	ctx.assert(existsSync(wal) && statSync(wal).size > 0, '12: the committed row is in the WAL');
	const raw = getRawClient();
	raw.run('BEGIN');
	try {
		const refused = await restoreFromBackup(archive);
		ctx.assert(
			!refused.success && refused.error?.includes('No restore was started') === true,
			`12: a failed snapshot stops the restore, got ${String(refused.error)}`,
		);
	} finally {
		raw.run('ROLLBACK');
	}
	ctx.assert(ctx.emails().includes('in-wal@example.com'), '12: the committed WAL row is kept');
}

/** 13. A missing rollback source is a failure. */
async function missingRollbackSource(ctx: BoundaryContext): Promise<void> {
	const before = readFileSync(ctx.dbPath);
	const missing = await refusal(() =>
		rollbackFromEmergency(ctx.dbPath, join(ctx.tmp, 'gone.db')),
	);
	ctx.assert(
		missing?.includes('is missing') === true,
		`13: a missing rollback source throws, got ${String(missing)}`,
	);
	ctx.assert(readFileSync(ctx.dbPath).equals(before), '13: the live file is unchanged');
}

/** Every review-fix case after the main cases, in order: 8 to 36. */
export async function reviewCases(ctx: BoundaryContext): Promise<void> {
	await linkRefusal(ctx);
	await unkeepableRecovery(ctx);
	await leftoverSweep(ctx);
	await configuredParentCases(ctx);
	const archive = listBackups()[0]?.filename ?? '';
	await exportCases(ctx, archive);
	await walSnapshotRefusal(ctx, join(ctx.backupDir, archive));
	await missingRollbackSource(ctx);
	await rollbackWording(ctx, join(ctx.backupDir, archive));
	await tablesAfterRestore(ctx, join(ctx.backupDir, archive));
	await accessCases(ctx);
	await pathCases(ctx);
	await nameCases(ctx);
	await replacementCases(ctx, join(ctx.backupDir, archive));
	await interruptionCases(ctx);
	await signOutCases(ctx, join(ctx.backupDir, archive));
}
