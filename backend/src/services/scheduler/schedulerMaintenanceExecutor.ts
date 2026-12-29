import { resolve } from 'node:path';

import { getConfig } from '../../config/configLoader.ts';
import { projectRoot } from '../../config/configUtils.ts';
import { BYTES_PER_MB } from '../../constants/files.ts';
import { getDb, runVacuum } from '../../db/index.ts';
import { systemMetrics } from '../../db/schema/systemMetrics.ts';
import { logDatabase } from '../../utils/logger.ts';
import { createBackup, verifyDatabaseIntegrity } from '../backupService.ts';
import { broadcast } from '../notificationService.ts';

/**
 * Database vacuum task - runs SQLite VACUUM to reclaim space and optimize performance.
 *
 * An unsuccessful VACUUM throws, so the scheduler records the run as failed with an error instead
 * of completed: runVacuum reports failure in its result rather than by throwing, and the executor
 * marks every returned result completed.
 *
 * @returns Vacuum operation results
 * @throws Error when VACUUM did not succeed
 */
function databaseVacuumTask(): {
	freedBytes: number;
	freedMB: string;
	sizeAfterMB: string;
	sizeBeforeMB: string;
	success: boolean;
} {
	const result = runVacuum();
	if (!result.success) {
		throw new Error('Database vacuum failed; see the server log for the cause');
	}
	return {
		freedBytes: result.freedBytes,
		freedMB: (result.freedBytes / BYTES_PER_MB).toFixed(2),
		sizeAfterMB: (result.sizeAfterBytes / BYTES_PER_MB).toFixed(2),
		sizeBeforeMB: (result.sizeBeforeBytes / BYTES_PER_MB).toFixed(2),
		success: result.success,
	};
}

/**
 * Database backup task - creates a backup of SQLite database.
 *
 * An unsuccessful backup throws, so the scheduler records the run as failed with the backup's own
 * error instead of completed: createBackup reports failure in its result (the direct Backup API
 * keeps that contract), and the executor marks every returned result completed.
 *
 * @returns Backup operation results
 * @throws Error naming the backup's error when the backup did not succeed
 */
async function databaseBackupTask(): Promise<{
	backupPath: string;
	durationMs: number;
	error: null | string;
	sizeMB: string;
	success: boolean;
	timestamp: string;
}> {
	const result = await createBackup();
	if (!result.success) {
		throw new Error(`Database backup failed: ${result.error ?? 'unknown error'}`);
	}
	return {
		backupPath: result.backupPath ?? '',
		durationMs: result.durationMs,
		error: result.error,
		sizeMB: (result.sizeBytes / BYTES_PER_MB).toFixed(2),
		success: result.success,
		timestamp: result.timestamp,
	};
}

/**
 * Record an integrity check result as a system metric.
 * @param result
 * @param result.durationMs
 * @param result.healthy
 * @param result.message
 * @param mode
 */
function recordIntegrityMetric(
	result: { durationMs: number; healthy: boolean; message: string },
	mode: string,
): void {
	getDb()
		.insert(systemMetrics)
		.values({
			metadata: {
				durationMs: result.durationMs,
				message: result.message,
				mode,
			} as Record<string, unknown>,
			metricType: 'database_integrity',
			value: result.healthy ? 1 : 0,
		})
		.run();
}

/**
 * Log and alert on integrity check result.
 * @param result
 * @param result.durationMs
 * @param result.healthy
 * @param result.message
 * @param mode
 */
function reportIntegrityResult(
	result: { durationMs: number; healthy: boolean; message: string },
	mode: string,
): void {
	if (!result.healthy) {
		logDatabase('error', 'Database integrity check failed', {
			durationMs: result.durationMs,
			message: result.message,
			mode,
		});
		broadcast({
			message: `Database integrity check failed: ${result.message}. Immediate attention required.`,
			minimumRole: 'ADMIN',
			title: 'Database Integrity Alert',
			type: 'error',
		});
	} else {
		logDatabase('info', 'Database integrity check passed', {
			durationMs: result.durationMs,
			mode,
		});
	}
}

/**
 * Database integrity check task - verifies database integrity and alerts on failures.
 *
 * Damage throws, once the metric, the log line and the alert are out, so the scheduler records the
 * run as failed with what was found instead of completed.
 *
 * @returns Integrity check results of a sound database
 * @throws Error naming what the check found when the database is damaged
 */
function databaseIntegrityCheckTask(): {
	durationMs: number;
	healthy: boolean;
	message: string;
	mode: string;
} {
	const config = getConfig();
	const dbPath = resolve(projectRoot, config.database.url.replace(/^file:/, ''));
	const mode = config.database.integrityCheck.mode as 'full' | 'quick';
	const result = verifyDatabaseIntegrity(dbPath, mode);

	recordIntegrityMetric(result, mode);
	reportIntegrityResult(result, mode);
	if (!result.healthy) {
		throw new Error(`Database integrity check failed: ${result.message}`);
	}

	return {
		durationMs: result.durationMs,
		healthy: result.healthy,
		message: result.message,
		mode,
	};
}

export { databaseBackupTask, databaseIntegrityCheckTask, databaseVacuumTask };
