/**
 * Port-based process discovery (stop.ts) and readiness polling (start.ts).
 *
 * Extracted from scripts/start.ts and scripts/stop.ts.
 */
import { spawnSync } from 'node:child_process';
import net from 'node:net';

/** Read a Windows listening row for the requested local port. */
export function parseWindowsListeningPid(output: string, port: number): null | string {
	for (const line of output.split('\n')) {
		const match = line.match(new RegExp(`:\\s*${port}\\s+.*LISTENING\\s+(\\d+)`));
		if (match?.[1] && Number.isSafeInteger(Number(match[1])) && Number(match[1]) > 0)
			return match[1];
	}
	return null;
}

/**
 * Find process ID using a port (Windows).
 */
export function findPidOnPortWindows(port: number): null | string {
	try {
		const result = spawnSync('netstat', ['-ano'], {
			encoding: 'utf8',
			stdio: ['pipe', 'pipe', 'pipe'],
		});

		if (result.status !== 0 || !result.stdout) {
			return null;
		}

		return parseWindowsListeningPid(result.stdout, port);
	} catch {
		return null;
	}
}

/** Read a positive process owner from lsof output. */
export function parseUnixPortPid(output: string): null | string {
	for (const line of output.split('\n')) {
		const pid = line.trim();
		if (/^\d+$/.test(pid) && Number.isSafeInteger(Number(pid)) && Number(pid) > 0)
			return String(Number(pid));
	}
	return null;
}

/** Find a positive process owner from lsof's port lookup. */
export function findPidOnPortUnix(port: number): null | string {
	try {
		const result = spawnSync('lsof', ['-ti', `:${port}`], {
			encoding: 'utf8',
			stdio: ['pipe', 'pipe', 'pipe'],
		});

		if (result.status !== 0 || !result.stdout) {
			return null;
		}

		return parseUnixPortPid(result.stdout);
	} catch {
		return null;
	}
}

/** A response from either loopback address proves that an HTTP service still occupies the port. */
export async function probeHttpPort(port: number): Promise<boolean> {
	for (const host of ['127.0.0.1', 'localhost']) {
		try {
			const response = await fetch(`http://${host}:${port}/`, {
				redirect: 'manual',
				signal: AbortSignal.timeout(750),
			});
			await response.body?.cancel();
			return true;
		} catch {
			// Refused connection or a non-HTTP listener; try the other loopback address.
		}
	}
	return false;
}

/**
 * How long a service that is still running may take to start listening. A cold backend start
 * (right after an install or build, on a loaded machine) spends well over ten seconds loading
 * modules before it writes its first log line; the smoke runbook's own readiness waits allow 30.
 */
export const PORT_CHECK_TIMEOUT_MS = 30_000;
export const PORT_CHECK_INTERVAL_MS = 500;

/** Why a readiness wait ended. `exited` means the watched process died before it listened. */
export type PortWaitResult = 'exited' | 'listening' | 'timeout';

export interface WaitForPortOptions {
	/** Returns false once the watched process has exited, so a crash fails fast instead of waiting out the deadline. */
	isAlive?: () => boolean;
	/**
	 * Returns true while the service is updating its database, which can take as long as it needs:
	 * the deadline starts anew once it returns false.
	 */
	isUpdating?: () => boolean;
	/** Called with the seconds waited so far, once for every `timeoutMs` that an update takes. */
	onUpdating?: (seconds: number) => void;
	timeoutMs?: number;
}

/**
 * Wait for a port to accept a TCP connection. A slow start is not a failure while the process is
 * alive; a process that exits before listening is reported at once as `exited`. While it updates its
 * database, the wait has no limit.
 */
export async function waitForPort(
	port: number,
	serviceName: string,
	options: WaitForPortOptions = {},
): Promise<PortWaitResult> {
	const timeoutMs = options.timeoutMs ?? PORT_CHECK_TIMEOUT_MS;
	const started = Date.now();
	let deadline = started + timeoutMs;
	let nextNotice = deadline;

	while (Date.now() < deadline) {
		if (options.isAlive && !options.isAlive()) return 'exited';
		if (options.isUpdating?.()) {
			deadline = Date.now() + timeoutMs;
			if (Date.now() >= nextNotice) {
				options.onUpdating?.(Math.round((Date.now() - started) / 1000));
				nextNotice += timeoutMs;
			}
		}
		const socket = new net.Socket();
		const available = await new Promise<boolean>((resolve) => {
			socket.setTimeout(PORT_CHECK_INTERVAL_MS);
			socket.once('connect', () => {
				socket.destroy();
				resolve(true);
			});
			socket.once('error', () => {
				socket.destroy();
				resolve(false);
			});
			socket.once('timeout', () => {
				socket.destroy();
				resolve(false);
			});
			socket.connect(port, '127.0.0.1');
		});

		if (available) {
			console.log(`   ✓ ${serviceName} listening on port ${port}`);
			return 'listening';
		}
		// A refused connection returns at once; pause so the wait does not spin on the CPU the
		// starting service needs.
		await new Promise((done) => setTimeout(done, PORT_CHECK_INTERVAL_MS));
	}

	return 'timeout';
}
