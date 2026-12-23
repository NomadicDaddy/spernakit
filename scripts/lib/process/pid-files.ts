/**
 * PID file management shared by start.ts and stop.ts.
 *
 * Extracted from scripts/start.ts and scripts/stop.ts. The two scripts use
 * intentionally different read semantics, preserved here as separate exports:
 * - readPidFile (start): lenient Number() parse, never touches the file.
 * - readPidFileOrCleanup (stop): parseInt() parse, removes garbage PID files.
 */
import fs from 'node:fs';
import path from 'node:path';

import { processStart } from './process-start.ts';

/**
 * Check if a process with a given PID is alive.
 */
export function isProcessAlive(pid: number): boolean {
	if (!Number.isSafeInteger(pid) || pid <= 0) return false;
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

/** Where a service's start is recorded. It ends in .pid so clear-logs removes it with the rest. */
function startPath(logsDir: string, name: string): string {
	return path.join(logsDir, `${name}.start.pid`);
}

/**
 * Write a PID file for later process management, and beside it when that process started. The PID
 * file itself holds only the number, because other tools read it as one.
 */
export function writePidFile(logsDir: string, name: string, pid: number): void {
	const start = processStart(pid);
	fs.writeFileSync(startPath(logsDir, name), start === null ? '' : `${pid} ${start}`, 'utf8');
	fs.writeFileSync(path.join(logsDir, `${name}.pid`), String(pid), 'utf8');
}

/**
 * Is the process now running as `pid` the one recorded for this service? A PID file left by a
 * crash or a reboot can name any later process, so without a matching start it is never ours.
 */
export function isRecordedProcess(logsDir: string, name: string, pid: number): boolean {
	const start = processStart(pid);
	if (start === null) return false;
	try {
		return fs.readFileSync(startPath(logsDir, name), 'utf8') === `${pid} ${start}`;
	} catch {
		return false;
	}
}

/**
 * Read a PID file if it exists (lenient flavor used by start.ts).
 */
export function readPidFile(logsDir: string, name: string): null | number {
	const pidPath = path.join(logsDir, `${name}.pid`);
	if (!fs.existsSync(pidPath)) return null;
	const content = fs.readFileSync(pidPath, 'utf8').trim();
	const pid = Number(content);
	return Number.isFinite(pid) && pid > 0 ? pid : null;
}

/**
 * Remove a PID file and the start recorded beside it.
 */
export function removePidFile(logsDir: string, name: string): void {
	for (const file of [path.join(logsDir, `${name}.pid`), startPath(logsDir, name)]) {
		try {
			fs.rmSync(file, { force: true });
		} catch {
			// Ignore cleanup errors
		}
	}
}

/**
 * Read a PID from a PID file (stop.ts flavor). Returns null if file missing
 * or PID is stale; removes the file when it contains a garbage PID.
 */
export function readPidFileOrCleanup(logsDir: string, name: string): null | number {
	const pidPath = path.join(logsDir, `${name}.pid`);

	if (!fs.existsSync(pidPath)) {
		return null;
	}

	try {
		const content = fs.readFileSync(pidPath, 'utf8').trim();
		const pid = parseInt(content, 10);

		if (isNaN(pid) || pid <= 0) {
			removePidFile(logsDir, name);
			return null;
		}

		return pid;
	} catch {
		return null;
	}
}

/**
 * Kill a process by PID file if it exists (used by start.ts failure cleanup).
 */
export function killProcessByPidFile(logsDir: string, name: string): void {
	const pid = readPidFile(logsDir, name);
	if (pid) {
		try {
			if (isRecordedProcess(logsDir, name, pid)) process.kill(pid, 'SIGTERM');
		} catch {
			// Process already dead
		}
		removePidFile(logsDir, name);
	}
}
