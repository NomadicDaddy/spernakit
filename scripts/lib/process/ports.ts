/** Readiness polling: wait for a port to accept connections. */
import net from 'node:net';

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
	/** Asked when the port answers. While it returns false, the wait goes on. */
	isReady?: () => boolean;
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

		if (available && (options.isReady?.() ?? true)) {
			console.log(`   ✓ ${serviceName} listening on port ${port}`);
			return 'listening';
		}
		// A connection that is refused or not ours returns at once; pause so the wait does not spin on the CPU the
		// starting service needs.
		await new Promise((done) => setTimeout(done, PORT_CHECK_INTERVAL_MS));
	}

	return 'timeout';
}
