/** Which process started another one, to tell whether a server is the one this run launched. */
import { dlopen, FFIType, ptr } from 'bun:ffi';
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';

import { withWindowsProcess } from './process-start.ts';

/** `PROCESS_BASIC_INFORMATION` holds six 8-byte values; the last one is the parent's number. */
const BASIC_INFORMATION_VALUES = 6;
/** start.ts launches a supervisor and that one the server. A shim may stand between them. */
const MAX_GENERATIONS = 5;

function openNtdll() {
	return dlopen('ntdll.dll', {
		NtQueryInformationProcess: {
			args: [FFIType.u64, FFIType.u32, FFIType.ptr, FFIType.u32, FFIType.ptr],
			returns: FFIType.i32,
		},
	}).symbols;
}

let ntdll: ReturnType<typeof openNtdll> | undefined;

function windowsParent(pid: number): null | number {
	return withWindowsProcess(pid, (handle) => {
		ntdll ??= openNtdll();
		const values = new BigUint64Array(BASIC_INFORMATION_VALUES);
		const status = ntdll.NtQueryInformationProcess(
			handle,
			0,
			ptr(values),
			values.byteLength,
			null,
		);
		return status === 0 ? Number(values[BASIC_INFORMATION_VALUES - 1]) : null;
	});
}

function linuxParent(pid: number): number {
	const stat = readFileSync(`/proc/${String(pid)}/stat`, 'utf8');
	// The command name can hold spaces and parentheses, so count fields from its closing one.
	return Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]);
}

function psParent(pid: number): number {
	const result = spawnSync('ps', ['-o', 'ppid=', '-p', String(pid)], {
		encoding: 'utf8',
		env: { LC_ALL: 'C', PATH: process.env['PATH'] },
	});
	return Number(result.stdout);
}

function parentOf(pid: number): null | number {
	if (process.platform === 'win32') return windowsParent(pid);
	return process.platform === 'linux' ? linuxParent(pid) : psParent(pid);
}

/** Every process that can be read on Linux or macOS, with its parent's number. */
function unixParents(): Map<number, number> {
	const parents = new Map<number, number>();
	if (process.platform === 'linux') {
		for (const name of readdirSync('/proc').filter((entry) => /^\d+$/.test(entry))) {
			try {
				parents.set(Number(name), linuxParent(Number(name)));
			} catch {
				// It ended in the meantime.
			}
		}
		return parents;
	}
	const { stdout } = spawnSync('ps', ['-A', '-o', 'pid=,ppid='], { encoding: 'utf8' });
	for (const line of stdout.split('\n')) {
		const [pid, parent] = line.trim().split(/\s+/).map(Number);
		if (pid && parent) parents.set(pid, parent);
	}
	return parents;
}

/** A process and everything it or its children started. Not for Windows, where taskkill knows. */
export function unixProcessTree(root: number): number[] {
	const parents = unixParents();
	const tree = [root];
	// The list grows while it is read, so each process found is asked for its own children in turn.
	for (const pid of tree) {
		for (const [child, parent] of parents) if (parent === pid) tree.push(child);
	}
	return tree;
}

/**
 * Is `pid` the process `ancestor`, or one that it or its children started?
 * @param pid - The process in question
 * @param ancestor - A process that is known to be running
 * @returns False as well when a process on the way has ended or can't be read
 */
export function isProcessBeneath(pid: number, ancestor: number): boolean {
	let current: null | number = pid;
	for (let steps = 0; steps <= MAX_GENERATIONS; steps++) {
		if (current === ancestor) return true;
		if (current === null || !Number.isSafeInteger(current) || current <= 1) return false;
		try {
			current = parentOf(current);
		} catch {
			return false;
		}
	}
	return false;
}
