/** Which programs listen on a port. Used by start.ts, dev-with-logs.ts and stop.ts. */
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync, readlinkSync } from 'node:fs';
import path from 'node:path';

import { isProcessBeneath } from './process-parent.ts';

/** `/proc/net/tcp` writes the state LISTEN as this. */
const LINUX_LISTEN = '0A';

function isPid(value: number): boolean {
	return Number.isSafeInteger(value) && value > 0;
}

function run(command: string, args: string[]): string {
	const result = spawnSync(command, args, { encoding: 'utf8', windowsHide: true });
	return result.status === 0 ? result.stdout : '';
}

/**
 * Read the owners of a listening port from `netstat -ano`. A row that waits for connections has no
 * remote port; its state is written in the language of Windows, so it can't be searched for.
 * Windows sometimes writes process 0 for a port that answers. That is no owner.
 */
export function parseWindowsListeners(output: string, port: number): number[] {
	const pids = output.split('\n').flatMap((line) => {
		const [protocol, local, remote, ...rest] = line.trim().split(/\s+/);
		const isListening = protocol === 'TCP' && remote?.endsWith(':0');
		return isListening && local?.endsWith(`:${String(port)}`) ? [Number(rest.at(-1))] : [];
	});
	return [...new Set(pids.filter(isPid))];
}

/** Read the process numbers that `lsof -t` prints, one to a line. */
export function parseLsofListeners(output: string): number[] {
	return output
		.split('\n')
		.filter((line) => /^\d+$/.test(line.trim()))
		.map(Number)
		.filter(isPid);
}

/** Read the sockets that wait for connections on a port from `/proc/net/tcp` or `tcp6`. */
export function parseLinuxListeningSockets(table: string, port: number): string[] {
	const suffix = `:${port.toString(16).toUpperCase().padStart(4, '0')}`;
	return table.split('\n').flatMap((line) => {
		const fields = line.trim().split(/\s+/);
		const inode = fields[9];
		return fields[1]?.endsWith(suffix) && fields[3] === LINUX_LISTEN && inode ? [inode] : [];
	});
}

/** What `read` returns, or nothing: a process can end, or belong to somebody else. */
function orNone<T>(read: () => T[]): T[] {
	try {
		return read();
	} catch {
		return [];
	}
}

/** Linux without lsof, which many images don't have: match the port's sockets to open files. */
function linuxListeners(port: number): number[] {
	const sockets = new Set(
		['/proc/net/tcp', '/proc/net/tcp6'].flatMap((table) =>
			orNone(() => parseLinuxListeningSockets(readFileSync(table, 'utf8'), port)),
		),
	);
	if (sockets.size === 0) return [];
	const holds = (pid: string): boolean => {
		const folder = path.join('/proc', pid, 'fd');
		return orNone(() => readdirSync(folder)).some((file) =>
			orNone(() => [readlinkSync(path.join(folder, file))]).some((target) =>
				sockets.has(/^socket:\[(\d+)\]$/.exec(target)?.[1] ?? ''),
			),
		);
	};
	return readdirSync('/proc')
		.filter((name) => /^\d+$/.test(name) && holds(name))
		.map(Number);
}

/**
 * Find the processes that listen on a port, on any of this computer's addresses.
 * @returns Their numbers. Empty doesn't prove the port free: the owner may be hidden from us.
 */
export function findListeners(port: number): number[] {
	if (process.platform === 'win32')
		return parseWindowsListeners(
			run('netstat', ['-ano', '-p', 'TCP']) + run('netstat', ['-ano', '-p', 'TCPv6']),
			port,
		);
	if (process.platform === 'linux') return linuxListeners(port);
	return parseLsofListeners(run('lsof', ['-nP', '-t', `-iTCP:${String(port)}`, '-sTCP:LISTEN']));
}

/**
 * The process that listens on the port, if it is the launched one or runs beneath it.
 * @returns Null as well when no owner can be read, or when somebody else listens there too
 */
export function findOwnListener(port: number, launchedPid: number): null | number {
	const pids = findListeners(port);
	const areOurs = pids.every((pid) => isProcessBeneath(pid, launchedPid));
	return areOurs ? (pids[0] ?? null) : null;
}

/** The name of the program that runs as `pid`, or null when it can't be read. */
export function programName(pid: number): null | string {
	const id = String(pid);
	if (process.platform === 'win32') {
		const row = run('tasklist', ['/FI', `PID eq ${id}`, '/FO', 'CSV', '/NH']);
		return /^"([^"]+)","\d+"/.exec(row.trim())?.[1] ?? null;
	}
	if (process.platform === 'linux')
		return orNone(() => [readFileSync(`/proc/${id}/comm`, 'utf8').trim()])[0] ?? null;
	return run('ps', ['-o', 'comm=', '-p', id]).trim() || null;
}
