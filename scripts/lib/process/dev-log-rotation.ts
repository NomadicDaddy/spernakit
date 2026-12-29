/**
 * Rotating log files for the launchers (scripts/dev-with-logs.ts and scrubbed-child.ts, which runs
 * under scripts/start.ts).
 *
 * A log goes on in the same file after a restart. It is moved aside when it is full or was last
 * written on another day, at the start and while the server runs. The seven newest of the files
 * moved aside are kept.
 *
 * On Windows a program that has the log open can keep it from being moved. The log then says so and
 * goes on in the same file, and the move is tried again a minute later: a log must never end over
 * this. An old file that can't be removed is left for the next time.
 */
import {
	appendFileSync,
	closeSync,
	existsSync,
	openSync,
	readdirSync,
	renameSync,
	rmSync,
	statSync,
} from 'node:fs';
import { join } from 'node:path';

const KEPT_FILES = 7;
const MAX_LOG_BYTES = 10 * 1024 * 1024;
const RETRY_MS = 60_000;

/** Where rotation reports what it did, so the launcher keeps its own console formatting. */
interface RotationReport {
	error: (message: string) => void;
	info: (message: string) => void;
}

/** `backend.log` becomes `backend-2026-12-29T13-31-05-1.log`, in local time. clear-logs.ts knows these names. */
function movedAsideName(logsDir: string, filename: string): string {
	const now = new Date();
	const local = new Date(now.getTime() - now.getTimezoneOffset() * 60_000);
	const stamp = local.toISOString().slice(0, 19).replaceAll(':', '-');
	for (let index = 1; ; index++) {
		const name = filename.replace(/\.log$/, `-${stamp}-${String(index)}.log`);
		if (!existsSync(join(logsDir, name))) return name;
	}
}

/** Is this an earlier part of the log? Before 3.58 some were called `20261229-1331-1-backend.log`. */
function isMovedAside(file: string, filename: string): boolean {
	const stem = `${filename.replace(/\.log$/, '')}-`;
	if (file.startsWith(stem))
		return /^\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d(?:-\d+)?\.log$/.test(file.slice(stem.length));
	return file.endsWith(`-${filename}`) && /^\d{8}-\d{4}(?:-\d+)?-/.test(file);
}

function messageOf(err: unknown): string {
	return err instanceof Error ? err.message : String(err);
}

/**
 * Keep the newest files moved aside. An empty one holds nothing and must not push out another.
 * @returns What couldn't be removed, and why
 */
function removeOldFiles(logsDir: string, filename: string): string[] {
	const files = readdirSync(logsDir)
		.filter((file) => isMovedAside(file, filename))
		.map((file) => {
			const { mtimeMs, size } = statSync(join(logsDir, file));
			return { mtimeMs, path: join(logsDir, file), size };
		})
		.sort((a, b) => b.mtimeMs - a.mtimeMs);
	const kept = files.filter(({ size }) => size > 0).slice(0, KEPT_FILES);
	return files
		.filter((file) => !kept.includes(file))
		.flatMap((file) => {
			try {
				rmSync(file.path, { force: true });
				return [];
			} catch (err) {
				return [messageOf(err)];
			}
		});
}

/** A log file that is moved aside every day and at a size. */
class RotatingLog {
	private day = new Date().toDateString();
	private fd: number | undefined;
	private readonly filename: string;
	private readonly logsDir: string;
	private readonly maxBytes: number;
	private readonly report: RotationReport;
	private retryAt = 0;
	private readonly retryMs: number;
	private size = 0;

	/**
	 * @param logsDir - The logs directory
	 * @param filename - The log file name inside logsDir
	 * @param report - Receives each rotation, and a failure
	 * @param maxBytes - The size at which the log is moved aside
	 * @param retryMs - How long to wait after a refused move
	 */
	constructor(
		logsDir: string,
		filename: string,
		report: RotationReport,
		maxBytes = MAX_LOG_BYTES,
		retryMs = RETRY_MS,
	) {
		this.logsDir = logsDir;
		this.filename = filename;
		this.maxBytes = maxBytes;
		this.report = report;
		this.retryMs = retryMs;
		this.attempt(() => {
			const info = statSync(this.path, { throwIfNoEntry: false });
			if (info) {
				this.size = info.size;
				this.day = info.mtime.toDateString();
			}
			this.moveAsideWhenDue();
			this.open();
		});
		this.removeOld();
	}

	/** Write a last piece, if there is one, and close the file. */
	end(text = ''): void {
		this.write(text);
		this.close();
	}

	/** Write at once, so that nothing is left to flush when the process ends. */
	write(text: string): void {
		if (text === '') return;
		this.attempt(() => {
			this.moveAsideWhenDue();
			this.append(text);
		});
	}

	private append(text: string): void {
		appendFileSync(this.open(), text);
		this.size += Buffer.byteLength(text);
	}

	private get path(): string {
		return join(this.logsDir, this.filename);
	}

	/** A log that can't be written must not end the server it belongs to. */
	private attempt(work: () => void): void {
		try {
			work();
		} catch (err) {
			this.report.error(`${this.filename}: ${messageOf(err)}`);
		}
	}

	private close(): void {
		if (this.fd !== undefined) closeSync(this.fd);
		this.fd = undefined;
	}

	private moveAsideWhenDue(): void {
		const today = new Date().toDateString();
		const isDue = this.size >= this.maxBytes || this.day !== today;
		if (!isDue || Date.now() < this.retryAt) return;
		if (this.size > 0) {
			const name = movedAsideName(this.logsDir, this.filename);
			this.retryAt = Date.now() + this.retryMs;
			this.close();
			try {
				renameSync(this.path, join(this.logsDir, name));
			} catch (err) {
				this.tell(`goes on in the same file: ${messageOf(err)}`);
				return;
			}
			this.report.info(`Moved ${this.filename} aside as ${name}`);
		}
		this.day = today;
		this.retryAt = 0;
		this.size = 0;
		this.removeOld();
	}

	private removeOld(): void {
		this.attempt(() => {
			const failed = removeOldFiles(this.logsDir, this.filename);
			if (failed.length > 0) this.tell(`older files stay for now: ${failed.join('; ')}`);
		});
	}

	/** In the log itself as well, because nobody sees the console of a server in the background. */
	private tell(problem: string): void {
		this.report.error(`${this.filename} ${problem}`);
		this.append(`[log rotation] ${this.filename} ${problem}\n`);
	}

	private open(): number {
		this.fd ??= openSync(this.path, 'a');
		return this.fd;
	}
}

export { RotatingLog, type RotationReport };
