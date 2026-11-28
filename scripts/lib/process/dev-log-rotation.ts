/**
 * Rotating log files for the development launcher (scripts/dev-with-logs.ts).
 *
 * An existing log is moved aside at startup when it is over 10MB or more than a day old, and
 * each new stream rotates daily or at 10MB, keeping 7 files. Rotated files are not compressed.
 */
import { existsSync, renameSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { createStream, type RotatingFileStream } from 'rotating-file-stream';

/** Where rotation reports what it did, so the launcher keeps its own console formatting. */
interface RotationReport {
	error: (message: string) => void;
	info: (message: string) => void;
}

/**
 * Rotate an existing log file if it exists and is large or old.
 * @param logsDir - The logs directory
 * @param filename - The log file name inside logsDir
 * @param report - Receives the rotation notice or failure
 */
async function rotateExistingLog(
	logsDir: string,
	filename: string,
	report: RotationReport,
): Promise<void> {
	const logPath = join(logsDir, filename);

	if (!existsSync(logPath)) {
		return; // No existing log file
	}

	try {
		const stats = statSync(logPath);
		const fileSizeMB = stats.size / (1024 * 1024);

		// Rotate if file is larger than 10MB or older than 1 day
		const fileAgeHours = (Date.now() - stats.mtime.getTime()) / (1000 * 60 * 60);
		const shouldRotate = fileSizeMB > 10 || fileAgeHours > 24;

		if (shouldRotate) {
			const timestamp = stats.mtime.toISOString().replace(/[:.]/g, '-').slice(0, 19);
			const rotatedName = filename.replace(/\.log$/, `-${timestamp}.log`);
			const rotatedPath = join(logsDir, rotatedName);

			renameSync(logPath, rotatedPath);
			report.info(
				`Rotated existing log: ${filename} → ${rotatedName} (${fileSizeMB.toFixed(2)}MB)`,
			);
		}
	} catch (err: unknown) {
		const typedErr = err instanceof Error ? err : new Error(String(err));
		report.error(`Failed to rotate ${filename}: ${typedErr.message}`);
	}
}

/**
 * Create a rotating file stream for logs, first moving aside an existing large or old log.
 * @param logsDir - The logs directory
 * @param filename - The log file name inside logsDir
 * @param report - Receives the rotation notice or failure
 * @returns The rotating stream
 */
function createRotatingStream(
	logsDir: string,
	filename: string,
	report: RotationReport,
): RotatingFileStream {
	// Rotate existing log file if needed
	rotateExistingLog(logsDir, filename, report);

	return createStream(filename, {
		interval: '1d', // Rotate daily
		maxFiles: 7, // Keep 7 days of logs
		maxSize: '10M', // Rotate when file reaches 10MB
		path: logsDir,
		// Note: compression disabled - rotated files will not be compressed
	});
}

export { createRotatingStream, type RotationReport };
