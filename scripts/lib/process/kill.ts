/**
 * Process termination helpers used by stop.ts and start.ts.
 *
 * Extracted from scripts/stop.ts.
 */
import { execSync } from 'node:child_process';

import { isProcessAlive } from './pid-files.ts';
import { unixProcessTree } from './process-parent.ts';
import { type ProcessIdentity, processStart } from './process-start.ts';

/**
 * Wait for a process to exit, checking every 500ms.
 * @returns true if the process exited within the timeout.
 */
function waitForExit(pid: number, timeoutMs: number): boolean {
	const start = Date.now();
	while (Date.now() - start < timeoutMs) {
		if (!isProcessAlive(pid)) return true;
		// Bun.sleepSync works on every supported platform, including Windows.
		Bun.sleepSync(500);
	}
	return !isProcessAlive(pid);
}

/** Graceful-shutdown budget before escalating to a forced kill. Matches the
 * app's 15s shutdown budget (drain sockets, flush logs, close DB). */
const GRACEFUL_EXIT_TIMEOUT_MS = 15_000;

/** How long a process that was killed by force may take to disappear. */
const FORCED_EXIT_TIMEOUT_MS = 2_000;

function isStillRunning({ pid, start }: ProcessIdentity): boolean {
	return isProcessAlive(pid) && (start === null || processStart(pid) === start);
}

function waitForAll(processes: ProcessIdentity[], timeoutMs: number): ProcessIdentity[] {
	const deadline = Date.now() + timeoutMs;
	let left = processes.filter(isStillRunning);
	while (left.length > 0 && Date.now() < deadline) {
		Bun.sleepSync(100);
		left = left.filter(isStillRunning);
	}
	return left;
}

/**
 * Ask a process to stop, and end by force what is left of it and everything beneath it. The tree is
 * read first: once the launched process is gone, nothing leads to a server that ignored the request.
 */
function stopUnixTree(root: number): void {
	const tree = unixProcessTree(root).map((pid) => ({ pid, start: processStart(pid) }));
	process.kill(root, 'SIGTERM');
	const stubborn = waitForAll(tree, GRACEFUL_EXIT_TIMEOUT_MS);
	for (const { pid } of stubborn) {
		console.log(`   ⚠ Process ${String(pid)} did not exit after SIGTERM, sending SIGKILL`);
		try {
			process.kill(pid, 'SIGKILL');
		} catch {
			// It has just ended, or we may not end it. The wait below tells which.
		}
	}
	const left = waitForAll(stubborn, FORCED_EXIT_TIMEOUT_MS).map(({ pid }) => pid);
	if (left.length > 0) throw new Error(`Still running: ${left.join(', ')}`);
}

/**
 * Kill a process by PID, and everything beneath it. Asks it to stop first, waits up to the app's
 * 15s shutdown budget, then ends what is left by force.
 */
export function killProcess(pid: number | string, label: string): boolean {
	const isWindows = process.platform === 'win32';
	const pidNum = Number(pid);
	if (!Number.isSafeInteger(pidNum) || pidNum <= 0) {
		console.log(`   Cannot stop an invalid process ID (${label})`);
		return false;
	}
	const pidStr = String(pidNum);

	try {
		if (isWindows) {
			// Windows has no SIGTERM equivalent for console processes: `taskkill`
			// without /F posts WM_CLOSE, which only windowed apps handle — bun/node
			// console processes ignore it. We still attempt the graceful form first
			// (harmless if ignored, lets windowed children close cleanly), wait
			// briefly, then force-kill the tree as the reliable path.
			try {
				execSync(`taskkill /T /PID ${pidStr}`, { stdio: 'pipe' });
			} catch {
				// Expected for console processes — fall through to forced kill.
			}
			if (!waitForExit(pidNum, 2_000)) {
				execSync(`taskkill /F /T /PID ${pidStr}`, { stdio: 'pipe' });
			}
		} else {
			stopUnixTree(pidNum);
		}
		console.log(`   ✓ Stopped process ${pidStr} (${label})`);
		return true;
	} catch (err) {
		console.log(`   ⚠ Could not stop process ${pidStr} (${label})`);
		// taskkill names each process of the tree that it could not end.
		const { message, stderr } = err as { stderr?: Buffer } & Error;
		const detail = stderr?.toString().trim() || message;
		if (detail) console.log(`     ${detail}`);
		return false;
	}
}
