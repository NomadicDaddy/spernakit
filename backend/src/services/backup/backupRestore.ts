/**
 * Database restore operations.
 *
 * Handles decryption, decompression, integrity verification,
 * emergency backup creation, and database file replacement, with every
 * plaintext intermediate kept in an owner-only staging folder.
 *
 * @module backupRestore
 */

import { basename } from 'node:path';

import type { Replacement } from './backupReplacement.ts';
import type { RestoreResult } from './backupRestoreHelpers.ts';

import { getConfig } from '../../config/configLoader.ts';
import { closeDatabase, getDb, initializeDatabase } from '../../db/index.ts';
import { logger } from '../../utils/logger.ts';
import { closeReadOnlyClient } from '../database-admin/rawClient.ts';
import { clearCachesOfReplacedDatabase } from './backupCaches.ts';
import { verifyDatabaseIntegrity } from './backupIntegrityService.ts';
import { prepareRestoredDatabase, signEveryoneOut } from './backupRestoredDatabase.ts';
import {
	buildRestoreFailure,
	keepRecoveryCopy,
	prepareForRestore,
	rollbackFromEmergency,
	validateBackupPath,
} from './backupRestoreHelpers.ts';
import { openStagingArea, type StagingArea } from './backupStaging.ts';

/**
 * Reopens the SQLite connection on the resolved database file path.
 *
 * Restore operates directly on the SQLite file, so the connection is reopened
 * with the absolute path (config.database.url keeps its `file:` prefix and is
 * only resolved in app.ts) and the configured busy timeout, matching app.ts.
 *
 * @param dbPath - Absolute path to the SQLite database file.
 */
function reopenDatabase(dbPath: string): void {
	const config = getConfig();
	initializeDatabase(dbPath, 'sqlite', undefined, config.database.busyTimeoutMs);
}

/**
 * Restores the pre-restore database file and reopens the configured connection.
 *
 * @param dbPath - Active database file path to replace from the emergency backup.
 * @param emergencyBackupPath - Raw pre-restore copy to roll back from.
 * @returns Whether the rollback completed; false means manual recovery is needed.
 */
async function attemptRollbackToEmergency(
	dbPath: string,
	emergencyBackupPath: string,
): Promise<boolean> {
	try {
		// Close any connection opened since the restore attempt before touching the file
		await closeDatabase();
		closeReadOnlyClient();
		await rollbackFromEmergency(dbPath, emergencyBackupPath);
		reopenDatabase(dbPath);
		logger.info('Rolled back to pre-restore state after failure');
		return true;
	} catch (err) {
		logger.error(
			{ error: err },
			'Failed to roll back after restore failure - manual recovery may be needed',
		);
		return false;
	}
}

/**
 * Close every connection and put the replacement in place of the live database.
 *
 * @param replacement - The checked and updated file
 * @param dbPath - The live database file
 * @returns Null, or why nothing was replaced; the live database is then as it was, and open again
 *   unless the reason says otherwise
 */
async function swapIn(replacement: Replacement, dbPath: string): Promise<null | string> {
	await closeDatabase();
	closeReadOnlyClient();
	try {
		await replacement.publish();
		return null;
	} catch (err) {
		logger.error({ err }, 'The restored database could not be put in place');
		const reason = err instanceof Error ? err.message : 'Unknown error';
		return isReopened(dbPath)
			? reason
			: `${reason}. The app can't open its database again, so restart it`;
	}
}

/**
 * Open the live database again after nothing was replaced.
 *
 * @param dbPath - The live database file
 * @returns Whether that worked
 */
function isReopened(dbPath: string): boolean {
	try {
		reopenDatabase(dbPath);
		return true;
	} catch (err) {
		logger.error({ err }, 'The current database could not be opened again');
		return false;
	}
}

/**
 * Open the database that was just put in place, and check it where it stands now.
 *
 * @param dbPath - The live database file
 * @throws Error when it fails its integrity check
 */
function openRestoredDatabase(dbPath: string): void {
	reopenDatabase(dbPath);
	const restoredIntegrity = verifyDatabaseIntegrity(dbPath, 'full');
	if (!restoredIntegrity.healthy) {
		logger.error(
			{ integrityMessage: restoredIntegrity.message },
			'Restored database integrity check failed',
		);
		throw new Error('Restored database integrity check failed');
	}
}

/**
 * The restore itself, with every plaintext intermediate in `staging`. A completed recovery copy of
 * the live database is published into the backup directory before the swap; if it cannot be, the
 * restore stops with the live database untouched. A failed swap rolls back from that copy, and the
 * result says whether the rollback worked and names the archive to restore by hand if it did not.
 *
 * @param backupPath - The archive to restore
 * @param startTime - When the restore started, for its duration
 * @param dbPath - The live database file
 * @param staging - This restore's owner-only staging area
 * @returns The restore result
 */
async function restoreThroughStaging(
	backupPath: string,
	startTime: number,
	dbPath: string,
	staging: StagingArea,
): Promise<RestoreResult> {
	const preparation = await prepareForRestore(backupPath, staging);
	if (preparation.error) {
		logger.error({ error: preparation.error }, 'Database restore preparation failed');
		return buildRestoreFailure(startTime, backupPath, preparation.error);
	}

	let replacement: Replacement;
	try {
		replacement = prepareRestoredDatabase(preparation.rawPath, dbPath);
	} catch (err) {
		logger.error({ err }, 'The backup could not be made ready');
		const errorMessage = err instanceof Error ? err.message : 'Unknown error';
		return buildRestoreFailure(
			startTime,
			backupPath,
			`${errorMessage}. The current database was not changed.`,
		);
	}
	try {
		return await replaceDatabase(backupPath, startTime, dbPath, staging, replacement);
	} finally {
		replacement.discard();
	}
}

/**
 * Keep a recovery copy of the live database, then swap the replacement in, open it and check it.
 *
 * @param backupPath - The archive that is restored
 * @param startTime - When the restore started, for its duration
 * @param dbPath - The live database file
 * @param staging - This restore's owner-only staging area
 * @param replacement - The database to put in place
 * @returns The restore result
 */
async function replaceDatabase(
	backupPath: string,
	startTime: number,
	dbPath: string,
	staging: StagingArea,
	replacement: Replacement,
): Promise<RestoreResult> {
	const recovery = await keepRecoveryCopy(dbPath, staging);
	if (recovery.error) {
		return buildRestoreFailure(
			startTime,
			backupPath,
			`Could not keep a recovery copy of the current database (${recovery.error}). No restore was started.`,
		);
	}
	const copy = recovery.copy;

	const refusal = await swapIn(replacement, dbPath);
	if (refusal !== null) {
		return buildRestoreFailure(
			startTime,
			backupPath,
			`${refusal}. The current database was not changed.`,
			copy?.name,
		);
	}

	try {
		openRestoredDatabase(dbPath);
		// Again, for whoever signed in to the old database while this one was made ready.
		signEveryoneOut(getDb());
		clearCachesOfReplacedDatabase();

		const durationMs = Math.round(performance.now() - startTime);
		logger.info({ durationMs, sourcePath: backupPath }, 'Database restored successfully');
		return {
			durationMs,
			emergencyBackupPath: copy?.name ?? null,
			error: null,
			sourcePath: basename(backupPath),
			success: true,
		};
	} catch (err) {
		const errorMessage = err instanceof Error ? err.message : 'Unknown error during restore';
		logger.error({ error: errorMessage }, 'Database restore failed');

		if (!copy) return buildRestoreFailure(startTime, backupPath, errorMessage);
		const rolledBack = await attemptRollbackToEmergency(dbPath, copy.rawPath);
		// The restored database was open in between, so its rows may have been read.
		clearCachesOfReplacedDatabase();
		const outcome = rolledBack
			? `${errorMessage}; the database was rolled back to how it was before the restore.`
			: `${errorMessage}; the rollback also failed, so the app can't use its database. Stop the app and restore the recovery copy ${copy.name} by hand, as the deployment guide describes.`;
		return buildRestoreFailure(startTime, backupPath, outcome, copy.name);
	}
}

async function performRestore(
	backupPath: string,
	startTime: number,
	dbPath: string,
): Promise<RestoreResult> {
	const pathValidation = validateBackupPath(backupPath);
	if (!pathValidation.valid) {
		logger.error({ error: pathValidation.error }, 'Database restore path validation failed');
		return buildRestoreFailure(startTime, backupPath, pathValidation.error ?? 'Invalid path');
	}

	let staging: StagingArea;
	try {
		staging = openStagingArea();
	} catch (err) {
		const errorMessage = err instanceof Error ? err.message : 'Unknown staging error';
		logger.error({ error: errorMessage }, 'Database restore staging failed');
		return buildRestoreFailure(startTime, backupPath, errorMessage);
	}
	try {
		return await restoreThroughStaging(backupPath, startTime, dbPath, staging);
	} finally {
		staging.dispose();
	}
}

/**
 * Restore the database from a backup file.
 *
 * @param backupPath - Path to the backup file to restore from
 * @param getDatabasePath - Function that returns the current database file path
 * @param isBackupRunningRef - Object with `value` property for mutex coordination
 * @param isBackupRunningRef.value - Boolean mutex flag indicating if a backup is in progress
 * @returns Restore operation result
 */
async function restoreFromBackup(
	backupPath: string,
	getDatabasePath: () => string,
	isBackupRunningRef: { value: boolean },
): Promise<RestoreResult> {
	const startTime = performance.now();

	if (isBackupRunningRef.value) {
		return buildRestoreFailure(
			startTime,
			backupPath,
			'A backup operation is already in progress',
		);
	}

	isBackupRunningRef.value = true;
	try {
		return await performRestore(backupPath, startTime, getDatabasePath());
	} finally {
		isBackupRunningRef.value = false;
	}
}

export { restoreFromBackup };
export type { RestoreResult };
