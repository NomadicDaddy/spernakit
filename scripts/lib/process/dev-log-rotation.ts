/**
 * Rotating log files for the launchers (scripts/dev-with-logs.ts and scrubbed-child.ts, which runs
 * under scripts/start.ts).
 *
 * A log goes on in the same file after a restart. It is moved aside when it is full or was last
 * written on another day, at the start and while the server runs. The seven newest of the files
 * moved aside are kept.
 */
import { readdirSync, rmSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { createStream, type RotatingFileStream } from 'rotating-file-stream';

const KEPT_FILES = 7;
const MAX_LOG_SIZE = '10M';

/** Where rotation reports what it did, so the launcher keeps its own console formatting. */
interface RotationReport {
	error: (message: string) => void;
	info: (message: string) => void;
}

/** `backend.log` becomes `backend-2026-12-29T13-31-05-1.log`, a name that clear-logs.ts knows. */
function movedAsideName(filename: string, time: Date, index: number): string {
	const stamp = time.toISOString().slice(0, 19).replaceAll(':', '-');
	return filename.replace(/\.log$/, `-${stamp}-${String(index)}.log`);
}

/** Is this an earlier part of the log? Before 3.58 some were called `20261229-1331-1-backend.log`. */
function isMovedAside(file: string, filename: string): boolean {
	const stem = `${filename.replace(/\.log$/, '')}-`;
	if (file.startsWith(stem))
		return /^\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d(?:-\d+)?\.log$/.test(file.slice(stem.length));
	return file.endsWith(`-${filename}`) && /^\d{8}-\d{4}(?:-\d+)?-/.test(file);
}

/** Keep the newest files moved aside. An empty one holds nothing and must not push out another. */
function removeOldFiles(logsDir: string, filename: string): void {
	const files = readdirSync(logsDir)
		.filter((file) => isMovedAside(file, filename))
		.map((file) => {
			const { mtimeMs, size } = statSync(join(logsDir, file));
			return { mtimeMs, path: join(logsDir, file), size };
		})
		.sort((a, b) => b.mtimeMs - a.mtimeMs);
	const kept = files.filter(({ size }) => size > 0).slice(0, KEPT_FILES);
	for (const file of files) if (!kept.includes(file)) rmSync(file.path, { force: true });
}

/**
 * Open a log that rotates every day and at a size.
 * @param logsDir - The logs directory
 * @param filename - The log file name inside logsDir
 * @param report - Receives each rotation, and a failure
 * @param size - The size at which the log is moved aside
 * @returns The rotating stream
 */
function createRotatingStream(
	logsDir: string,
	filename: string,
	report: RotationReport,
	size = MAX_LOG_SIZE,
): RotatingFileStream {
	const fail = (err: unknown): void =>
		report.error(`${filename}: ${err instanceof Error ? err.message : String(err)}`);
	const cleanUp = (): void => {
		try {
			removeOldFiles(logsDir, filename);
		} catch (err) {
			fail(err);
		}
	};
	// The library's own `maxFiles` counts only what it lists in a file of its own, so it isn't used.
	const stream = createStream(
		(rotated) =>
			rotated === null ? filename : movedAsideName(filename, rotated.time, rotated.index),
		{ initialRotation: true, interval: '1d', path: logsDir, size },
	);
	stream.on('rotated', (file) => {
		report.info(`Moved ${filename} aside as ${basename(file)}`);
		cleanUp();
	});
	stream.on('error', fail);
	cleanUp();
	return stream;
}

export { createRotatingStream, type RotationReport };
