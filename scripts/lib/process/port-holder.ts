/** Whether a port is free, and who holds it when it isn't. Nothing here ends a program. */
import net from 'node:net';

import { findListeners, programName } from './port-listeners.ts';
import { isProcessBeneath } from './process-parent.ts';

/** `localhost` can mean either address, and a program may listen on one of them only. */
const LOOPBACK_HOSTS = ['127.0.0.1', '::1'];
const CONNECT_TIMEOUT_MS = 750;
const FREE_POLL_MS = 200;
/** Nothing listens, or this computer has no such address. */
const FREE_CODES = new Set(['EADDRNOTAVAIL', 'EAFNOSUPPORT', 'ECONNREFUSED', 'ENETUNREACH']);

/** A plain connection, because the program there may not speak HTTP. Silence isn't a refusal. */
async function isRefused(port: number, host: string): Promise<boolean> {
	return new Promise((resolve) => {
		const socket = net.connect({ host, port });
		const settle = (refused: boolean): void => {
			socket.destroy();
			resolve(refused);
		};
		socket.setTimeout(CONNECT_TIMEOUT_MS);
		socket.once('connect', () => settle(false));
		socket.once('timeout', () => settle(false));
		socket.once('error', (err: NodeJS.ErrnoException) =>
			settle(FREE_CODES.has(err.code ?? '')),
		);
	});
}

/**
 * Does nothing accept connections on this port?
 * @param waitMs - How long to wait for a server that was just stopped to let go of it
 */
export async function isPortFree(port: number, waitMs = 0): Promise<boolean> {
	const deadline = Date.now() + waitMs;
	for (;;) {
		const refused = await Promise.all(LOOPBACK_HOSTS.map((host) => isRefused(port, host)));
		if (refused.every(Boolean)) return true;
		if (Date.now() >= deadline) return false;
		await Bun.sleep(FREE_POLL_MS);
	}
}

export interface PortHolderOptions {
	/** The number in the service's PID file, if there is one. */
	filePid?: null | number;
	findPids?: (port: number) => number[];
	/** The process that this run launched. It and those beneath it are not named. */
	launchedPid?: number;
	port: number;
	/** Where the port is set, such as `server.backendPort in config/app.json`. */
	setting: string;
}

/** Say who holds a port, and what to do about it. */
export function describePortHolder(options: PortHolderOptions): string {
	const { filePid = null, findPids = findListeners, launchedPid, port, setting } = options;
	const pids = findPids(port).filter(
		(pid) => launchedPid === undefined || !isProcessBeneath(pid, launchedPid),
	);
	const programs = pids.map(
		(pid) => `${programName(pid) ?? "a program whose name can't be read"} (PID ${String(pid)})`,
	);
	const holder =
		programs.length > 0
			? `Port ${String(port)} is in use by ${programs.join(' and ')}.`
			: `Port ${String(port)} is in use, but the program that has it can't be read.`;
	const isMaybeLaunched = programs.length === 0 && launchedPid !== undefined;
	const advice = isMaybeLaunched
		? [
				"It may be the server that was just launched, but that can't be confirmed.",
				'What was launched is stopped. See "Port 3331 is in use" in docs/template/TROUBLESHOOTING.md.',
			]
		: [
				"This checkout has no record of starting it, so it isn't stopped.",
				`Stop it yourself, or change ${setting}.`,
			];
	const lines = [holder, ...advice];
	if (filePid !== null && pids.some((pid) => isProcessBeneath(pid, filePid)))
		lines.push('The PID file points to it: it may have been started before an update.');
	return lines.map((line) => `   ${line}`).join('\n');
}
