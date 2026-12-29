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

import { isSameProcess, type ProcessIdentity, processStart } from './process-start.ts';

/**
 * Check if a process with a given PID is alive. One that we may not signal is: only "no such
 * process" means that it has ended.
 */
export function isProcessAlive(pid: number): boolean {
	if (!Number.isSafeInteger(pid) || pid <= 0) return false;
	try {
		process.kill(pid, 0);
		return !isUncollected(pid);
	} catch (err) {
		return (err as NodeJS.ErrnoException).code !== 'ESRCH';
	}
}

/**
 * Whether a process has ended and only waits for its parent to collect it (state Z). Linux still
 * answers signal 0 for one, and a parent that waits without returning to its event loop, as
 * waitForExit does, never collects it.
 */
function isUncollected(pid: number): boolean {
	if (process.platform !== 'linux') return false;
	try {
		const stat = fs.readFileSync(`/proc/${String(pid)}/stat`, 'utf8');
		// The command name can hold spaces and parentheses, so read the state after its closing one.
		return stat.slice(stat.lastIndexOf(')') + 2).startsWith('Z');
	} catch {
		return false;
	}
}

/** Where a service's start is recorded. It ends in .pid so clear-logs removes it with the rest. */
function startPath(logsDir: string, name: string): string {
	return path.join(logsDir, `${name}.start.pid`);
}

/** Where the process that listens on the service's port is recorded, once it does. */
function listenerPath(logsDir: string, name: string): string {
	return path.join(logsDir, `${name}.listener.pid`);
}

function writeIdentity(file: string, pid: number): ProcessIdentity {
	const start = processStart(pid);
	fs.writeFileSync(file, start === null ? '' : `${String(pid)} ${start}`, 'utf8');
	return { pid, start };
}

function readIdentity(file: string): null | ProcessIdentity {
	try {
		const [, pid, start] = /^(\d+) (.+)$/.exec(fs.readFileSync(file, 'utf8')) ?? [];
		return pid && start ? { pid: Number(pid), start } : null;
	} catch {
		return null;
	}
}

/**
 * Write a PID file for later process management, and beside it when that process started. The PID
 * file itself holds only the number, because other tools read it as one.
 * @returns The start, or null when it can't be read
 */
export function writePidFile(logsDir: string, name: string, pid: number): null | string {
	// The one from an earlier run says nothing about this one.
	fs.rmSync(listenerPath(logsDir, name), { force: true });
	const { start } = writeIdentity(startPath(logsDir, name), pid);
	fs.writeFileSync(path.join(logsDir, `${name}.pid`), String(pid), 'utf8');
	return start;
}

/**
 * Record which process listens for a service. It can outlive the one that was launched, and then
 * this is all that tells `bun run stop` that the server is ours.
 */
export function recordListener(logsDir: string, name: string, pid: number): ProcessIdentity {
	return writeIdentity(listenerPath(logsDir, name), pid);
}

/**
 * The processes recorded for a service that still run, the launched one first. A file left by a
 * crash or a reboot can name any later process, so without a matching start it is never ours.
 */
export function recordedProcesses(logsDir: string, name: string): ProcessIdentity[] {
	return [startPath(logsDir, name), listenerPath(logsDir, name)]
		.map(readIdentity)
		.filter((identity) => identity !== null)
		.filter(isSameProcess);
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
 * Remove a PID file and what is recorded beside it.
 */
export function removePidFile(logsDir: string, name: string): void {
	const recorded = [startPath(logsDir, name), listenerPath(logsDir, name)];
	for (const file of [path.join(logsDir, `${name}.pid`), ...recorded]) {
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
