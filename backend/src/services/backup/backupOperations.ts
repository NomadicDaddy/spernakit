import { existsSync } from 'node:fs';

import type { StagingArea } from './backupStaging.ts';

import { backupDatabaseTo } from '../../db/index.ts';
import { logger } from '../../utils/logger.ts';
import { sendAlertWithRetry } from '../notificationService.ts';
import { getByKeyRaw, update as updateSetting } from '../settingsService.ts';
import { compressBackupFile } from './backupCompressionService.ts';
import { encryptBackupFile } from './backupEncryptionService.ts';
import { verifyDatabaseIntegrity } from './backupIntegrityService.ts';
import { generateBackupFilename } from './backupLifecycleService.ts';

interface BackupResult {
	backupPath: null | string;
	compressed: boolean;
	durationMs: number;
	encrypted: boolean;
	error: null | string;
	sizeBytes: number;
	success: boolean;
	timestamp: string;
}

const BACKUP_STATUS_SETTING_KEY = 'backup.lastResult';

function buildBackupResult(
	timestamp: string,
	startTime: number,
	options: {
		backupPath?: null | string;
		compressed?: boolean;
		encrypted?: boolean;
		error?: null | string | undefined;
		sizeBytes?: number;
		success: boolean;
	},
): BackupResult {
	return {
		backupPath: options.backupPath ?? null,
		compressed: options.compressed ?? false,
		durationMs: Math.round(performance.now() - startTime),
		encrypted: options.encrypted ?? false,
		error: options.error ?? null,
		sizeBytes: options.sizeBytes ?? 0,
		success: options.success,
		timestamp,
	};
}

function persistBackupStatus(result: BackupResult): void {
	try {
		updateSetting({
			description: 'Last backup result (auto-persisted)',
			key: BACKUP_STATUS_SETTING_KEY,
			updatedBy: null,
			value: JSON.stringify(result),
		});
	} catch (err) {
		logger.warn(
			{ error: err instanceof Error ? err.message : 'Unknown error' },
			'Failed to persist backup status to settings table',
		);
	}
}

function loadPersistedBackupStatus(): BackupResult | null {
	try {
		const row = getByKeyRaw(BACKUP_STATUS_SETTING_KEY);
		if (row?.value) {
			return JSON.parse(row.value) as BackupResult;
		}
	} catch (err) {
		logger.warn(
			{ error: err instanceof Error ? err.message : 'Unknown error' },
			'Failed to parse persisted backup status',
		);
	}
	return null;
}

function notifyBackupFailure(error: string): void {
	void sendAlertWithRetry({
		checkType: 'backup',
		createdAt: new Date(),
		id: 0,
		message: `Backup failed: ${error}`,
		severity: 'critical',
	}).catch((err: unknown) => {
		logger.warn(
			{ error: err instanceof Error ? err.message : 'Unknown error' },
			'Failed to send backup failure alert',
		);
	});
}

/**
 * Take the raw snapshot of the live database into this job's owner-only staging folder and check
 * its integrity there. Nothing is written into the backup directory.
 *
 * @param dbPath - The live database file
 * @param staging - This job's staging area; disposing it removes the snapshot on any outcome
 * @returns The staged snapshot and the archive's base name, or an error
 */
function performBackupCopy(
	dbPath: string,
	staging: StagingArea,
): { error?: string; filename: string; stagedPath: string } {
	try {
		if (!existsSync(dbPath)) {
			logger.error({ dbPath }, 'Source database not found');
			return { error: 'Source database not found', filename: '', stagedPath: '' };
		}

		const filename = generateBackupFilename(dbPath);
		const stagedPath = staging.path(filename);
		backupDatabaseTo(stagedPath);

		const integrity = verifyDatabaseIntegrity(stagedPath, 'full');
		if (!integrity.healthy) {
			logger.error({ integrityMessage: integrity.message }, 'Backup integrity check failed');
			return { error: 'Backup integrity check failed', filename: '', stagedPath: '' };
		}

		return { filename, stagedPath };
	} catch (err) {
		const errorMessage =
			err instanceof Error ? err.message : 'Unknown error during backup copy';
		return { error: errorMessage, filename: '', stagedPath: '' };
	}
}

/**
 * Compress and encrypt a staged snapshot as configured, inside the staging folder, then publish
 * only the finished archive into the backup directory by rename. The raw snapshot and the gzip
 * output never appear there; on failure the caller's dispose removes whatever was staged.
 *
 * @param stagedRawPath - The raw snapshot inside the staging folder
 * @param filename - The archive's base name (`<db>.<timestamp>.backup.db`)
 * @param options - Whether to gzip and whether to encrypt
 * @param options.compress - Whether to apply gzip compression
 * @param options.encrypt - Whether to apply AES encryption
 * @param staging - This job's staging area
 * @returns The published archive path, or an error
 */
async function postProcessBackup(
	stagedRawPath: string,
	filename: string,
	options: { compress: boolean; encrypt: boolean },
	staging: StagingArea,
): Promise<{ error?: string; finalPath: string }> {
	let currentPath = stagedRawPath;
	let name = filename;

	try {
		if (options.compress) {
			name = `${name}.gz`;
			const compressedPath = staging.path(name);
			compressBackupFile(currentPath, compressedPath);
			currentPath = compressedPath;
		}

		if (options.encrypt) {
			name = `${name}.enc`;
			const encryptedPath = staging.path(name);
			await encryptBackupFile(currentPath, encryptedPath);
			currentPath = encryptedPath;
		}

		const finalPath = staging.publish(currentPath, name);
		logger.info({ path: finalPath, ...options }, 'Backup archive published');
		return { finalPath };
	} catch (err) {
		const errorMessage =
			err instanceof Error ? err.message : 'Unknown error during backup post-processing';
		return { error: errorMessage, finalPath: '' };
	}
}

export {
	type BackupResult,
	buildBackupResult,
	loadPersistedBackupStatus,
	notifyBackupFailure,
	performBackupCopy,
	persistBackupStatus,
	postProcessBackup,
};
