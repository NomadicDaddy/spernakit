/**
 * Helpers for database restore operations: backup path validation,
 * emergency backup creation, publication and rollback, decrypt/decompress
 * preparation in the staging area, and failure-result construction.
 *
 * @module backupRestoreHelpers
 */

import { copyFileSync, existsSync, unlinkSync } from 'node:fs';
import { basename, relative, resolve } from 'node:path';

import { getConfig } from '../../config/configLoader.ts';
import { backupDatabaseTo } from '../../db/index.ts';
import { logger } from '../../utils/logger.ts';
import { decompressBackupFile } from './backupCompressionService.ts';
import { decryptBackupFile } from './backupEncryptionService.ts';
import { getBackupDirectory } from './backupLifecycleService.ts';
import { postProcessBackup } from './backupOperations.ts';
import { STAGING_DIRNAME, type StagingArea } from './backupStaging.ts';

interface RestoreResult {
	durationMs: number;
	emergencyBackupPath: null | string;
	error: null | string;
	sourcePath: string;
	success: boolean;
	warnings?: string[];
}

function validateBackupPath(backupPath: string): { error?: string; valid: boolean } {
	const backupDir = getBackupDirectory();
	const resolvedPath = resolve(backupPath);

	// Use path.relative() for cross-platform path containment check.
	// If the resolved path escapes the backup directory, relative() will start with '..'
	const rel = relative(backupDir, resolvedPath);
	if (rel.startsWith('..') || resolvedPath === backupDir) {
		return { error: 'Invalid backup path: must be within the backup directory', valid: false };
	}
	// The staging folder holds other jobs' plaintext intermediates, never a finished archive.
	if (rel.split(/[\\/]/)[0] === STAGING_DIRNAME) {
		return { error: 'Invalid backup path: the staging folder holds no archives', valid: false };
	}

	if (!existsSync(resolvedPath)) {
		logger.error({ resolvedPath }, 'Backup file not found');
		return { error: 'Backup file not found', valid: false };
	}

	return { valid: true };
}

/**
 * Snapshot the live database into this restore's staging folder before it is replaced, with
 * VACUUM INTO, which reads a consistent view including committed WAL frames. There is no fallback
 * to copying the main file: under WAL that copy can miss committed data and still look healthy, so
 * a failed snapshot throws and the restore stops before the swap. The snapshot stays in staging,
 * owner-only, until keepRecoveryCopy publishes it as a finished archive.
 *
 * @param dbPath - The live database file
 * @param staging - This restore's staging area
 * @returns The staged snapshot path, or null when there is no live database
 * @throws Error when the consistent snapshot cannot be taken
 */
function createEmergencyBackup(dbPath: string, staging: StagingArea): null | string {
	if (!existsSync(dbPath)) {
		return null;
	}

	const emergencyBackupPath = staging.path(`emergency-${Date.now()}.backup.db`);
	backupDatabaseTo(emergencyBackupPath);
	logger.info('Created emergency backup before restore');
	return emergencyBackupPath;
}

/** The pre-restore copy, published before the live database is touched. */
interface RecoveryCopy {
	/** The published archive's name in the backup directory, reported in the restore result. */
	name: string;
	/** A raw SQLite copy to roll back from: the staged snapshot, or the published file itself. */
	rawPath: string;
}

/**
 * Keep a recoverable copy of the live database before a restore replaces it. The snapshot is taken
 * in staging and published at once as a finished archive, compressed and encrypted as configured,
 * so a completed recovery copy sits in the backup directory (listed, restorable, outside staging)
 * before the swap. A later rollback failure, or the staging cleanup, cannot lose it. The raw copy to
 * roll back from stays in staging, unless nothing transformed it and publication moved it.
 *
 * @param dbPath - The live database file
 * @param staging - This restore's staging area
 * @returns The recovery copy, null when there is no live database, or an error that must stop the
 *   restore before the swap
 */
async function keepRecoveryCopy(
	dbPath: string,
	staging: StagingArea,
): Promise<{ copy: null | RecoveryCopy; error?: string }> {
	let stagedPath: null | string;
	try {
		stagedPath = createEmergencyBackup(dbPath, staging);
	} catch (err) {
		return { copy: null, error: err instanceof Error ? err.message : 'Unknown snapshot error' };
	}
	if (!stagedPath) return { copy: null };

	const { compress, encrypt } = getConfig().database.backup;
	const result = await postProcessBackup(
		stagedPath,
		basename(stagedPath),
		{ compress, encrypt },
		staging,
	);
	if (result.error) {
		logger.error({ error: result.error }, 'Could not publish the emergency backup');
		return { copy: null, error: result.error };
	}
	return {
		copy: {
			name: basename(result.finalPath),
			rawPath: existsSync(stagedPath) ? stagedPath : result.finalPath,
		},
	};
}

/**
 * Remove stale WAL/SHM sidecar files so a database file copied into place is
 * not paired with sidecars from the previous database state.
 *
 * @param dbPath - Database file path whose sidecars should be removed.
 */
function removeDbSidecarFiles(dbPath: string): void {
	for (const suffix of ['-wal', '-shm']) {
		const sidecarPath = `${dbPath}${suffix}`;
		if (existsSync(sidecarPath)) {
			unlinkSync(sidecarPath);
			logger.info({ path: sidecarPath }, 'Removed stale database sidecar file');
		}
	}
}

/**
 * Put the pre-restore copy back in place of the live database.
 *
 * @param dbPath - The live database file
 * @param emergencyBackupPath - The raw pre-restore copy
 * @throws Error when the copy is missing, so a rollback with nothing to roll back to never reads
 *   as success
 */
function rollbackFromEmergency(dbPath: string, emergencyBackupPath: string): void {
	if (!existsSync(emergencyBackupPath)) {
		throw new Error(`Rollback source ${emergencyBackupPath} is missing`);
	}
	removeDbSidecarFiles(dbPath);
	copyFileSync(emergencyBackupPath, dbPath);
	logger.info({ path: emergencyBackupPath }, 'Rolled back from emergency backup');
}

/**
 * Prepare a backup file for restore by decrypting and/or decompressing as needed, writing each
 * plaintext intermediate into this restore's owner-only staging folder, never the backup directory.
 * Disposing the staging area removes them, including a partial output from a failed step.
 *
 * @param backupPath - Path to the backup file
 * @param staging - This restore's staging area
 * @returns Raw SQLite path ready for integrity check and restore, and optional error
 */
async function prepareForRestore(
	backupPath: string,
	staging: StagingArea,
): Promise<{ error?: string; rawPath: string }> {
	let currentPath = resolve(backupPath);

	try {
		if (currentPath.endsWith('.enc')) {
			const decryptedPath = staging.path('restore.decrypted');
			await decryptBackupFile(currentPath, decryptedPath);
			currentPath = decryptedPath;
		}

		if (backupPath.endsWith('.gz.enc') || backupPath.endsWith('.gz')) {
			const decompressedPath = staging.path('restore.raw.db');
			await decompressBackupFile(currentPath, decompressedPath);
			currentPath = decompressedPath;
		}

		return { rawPath: currentPath };
	} catch (err) {
		const errorMessage =
			err instanceof Error ? err.message : 'Unknown error preparing backup for restore';
		return { error: errorMessage, rawPath: '' };
	}
}

function buildRestoreFailure(
	startTime: number,
	backupPath: string,
	error: string,
	emergencyBackupPath: null | string = null,
): RestoreResult {
	return {
		durationMs: Math.round(performance.now() - startTime),
		emergencyBackupPath: emergencyBackupPath ? basename(emergencyBackupPath) : null,
		error,
		sourcePath: basename(backupPath),
		success: false,
	};
}

export {
	buildRestoreFailure,
	keepRecoveryCopy,
	prepareForRestore,
	removeDbSidecarFiles,
	rollbackFromEmergency,
	validateBackupPath,
};
export type { RestoreResult };
