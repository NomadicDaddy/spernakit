import { statSync } from 'node:fs';
import { resolve } from 'node:path';

import type { RestoreResult } from './backupRestore.ts';

import { getConfig } from '../../config/configLoader.ts';
import { projectRoot } from '../../config/configUtils.ts';
import { BYTES_PER_MB } from '../../constants/files.ts';
import { logger } from '../../utils/logger.ts';
import { cleanupOldBackups, listBackups } from './backupLifecycleService.ts';
import {
	type BackupResult,
	buildBackupResult,
	loadPersistedBackupStatus,
	notifyBackupFailure,
	performBackupCopy,
	persistBackupStatus,
	postProcessBackup,
} from './backupOperations.ts';
import { restoreFromBackup as restoreFromBackupImpl } from './backupRestore.ts';
import { openStagingArea, type StagingArea } from './backupStaging.ts';

interface BackupStatus {
	backupCount: number;
	backups: {
		compressed: boolean;
		encrypted: boolean;
		filename: string;
		sizeBytes: number;
		timestamp: string;
	}[];
	compress: boolean;
	enabled: boolean;
	encrypt: boolean;
	intervalHours: number;
	lastBackup: {
		compressed: boolean;
		encrypted: boolean;
		error: null | string;
		sizeBytes: number;
		success: boolean;
		timestamp: string;
	} | null;
	retentionDays: number;
	totalSizeBytes: number;
}

let lastBackupResult: BackupResult | null = null;
const backupMutex = { value: false };

function getDatabasePath(): string {
	const config = getConfig();
	return resolve(projectRoot, config.database.url.replace(/^file:/, ''));
}

function validateBackupEnabled(): { enabled: boolean; error?: string } {
	const config = getConfig();
	if (!config.database.backup.enabled) {
		return { enabled: false, error: 'Backup is disabled in configuration' };
	}
	return { enabled: true };
}

function finalizeBackupResult(
	timestamp: string,
	startTime: number,
	options: Parameters<typeof buildBackupResult>[2],
): BackupResult {
	const result = buildBackupResult(timestamp, startTime, options);
	lastBackupResult = result;
	persistBackupStatus(result);
	return result;
}

/**
 * Snapshot, compress and encrypt as configured inside the job's staging folder, then publish the
 * finished archive into the backup directory.
 *
 * @param staging - This job's owner-only staging area
 * @returns The published archive path, or an error
 */
async function stageAndPublishBackup(
	staging: StagingArea,
): Promise<{ error?: string; finalPath: string }> {
	const { compress, encrypt } = getConfig().database.backup;
	const copy = performBackupCopy(getDatabasePath(), staging);
	if (copy.error) return { error: copy.error, finalPath: '' };
	return postProcessBackup(copy.stagedPath, copy.filename, { compress, encrypt }, staging);
}

async function runBackupJob(timestamp: string, startTime: number): Promise<BackupResult> {
	let staging: StagingArea | undefined;
	let outcome: { error?: string; finalPath: string };
	try {
		staging = openStagingArea();
		outcome = await stageAndPublishBackup(staging);
	} catch (err) {
		outcome = {
			error: err instanceof Error ? err.message : 'Unknown error during backup',
			finalPath: '',
		};
	} finally {
		staging?.dispose();
	}

	if (outcome.error) {
		logger.error({ error: outcome.error }, 'Database backup failed');
		notifyBackupFailure(outcome.error);
		return finalizeBackupResult(timestamp, startTime, { error: outcome.error, success: false });
	}

	const { compress, encrypt } = getConfig().database.backup;
	const stats = statSync(outcome.finalPath);
	logger.info(
		{
			compressed: compress,
			durationMs: Math.round(performance.now() - startTime),
			encrypted: encrypt,
			path: outcome.finalPath,
			sizeMB: (stats.size / BYTES_PER_MB).toFixed(2),
		},
		'Database backup created successfully',
	);

	await cleanupOldBackups();

	return finalizeBackupResult(timestamp, startTime, {
		backupPath: outcome.finalPath,
		compressed: compress,
		encrypted: encrypt,
		sizeBytes: stats.size,
		success: true,
	});
}

export async function createBackup(): Promise<BackupResult> {
	const timestamp = new Date().toISOString();
	const startTime = performance.now();

	if (backupMutex.value) {
		return finalizeBackupResult(timestamp, startTime, {
			error: 'A backup operation is already in progress',
			success: false,
		});
	}

	backupMutex.value = true;
	try {
		const validation = validateBackupEnabled();
		if (!validation.enabled) {
			return finalizeBackupResult(timestamp, startTime, {
				error: validation.error,
				success: false,
			});
		}
		return await runBackupJob(timestamp, startTime);
	} finally {
		backupMutex.value = false;
	}
}

export async function restoreFromBackup(backupPath: string): Promise<RestoreResult> {
	return restoreFromBackupImpl(backupPath, getDatabasePath, backupMutex);
}

export function getBackupStatus(): BackupStatus {
	if (!lastBackupResult) {
		lastBackupResult = loadPersistedBackupStatus();
	}
	const config = getConfig();
	const backups = listBackups();
	const totalSizeBytes = backups.reduce((sum, b) => sum + b.sizeBytes, 0);

	return {
		backupCount: backups.length,
		backups,
		compress: config.database.backup.compress,
		enabled: config.database.backup.enabled,
		encrypt: config.database.backup.encrypt,
		intervalHours: config.database.backup.intervalHours,
		lastBackup: lastBackupResult
			? {
					compressed: lastBackupResult.compressed,
					encrypted: lastBackupResult.encrypted,
					error: lastBackupResult.error,
					sizeBytes: lastBackupResult.sizeBytes,
					success: lastBackupResult.success,
					timestamp: lastBackupResult.timestamp,
				}
			: null,
		retentionDays: config.database.backup.retentionDays,
		totalSizeBytes,
	};
}
