/**
 * When a process started, as a token that tells it apart from a later one given the same number.
 *
 * Windows and Linux both hand process numbers out again, and a reboot makes every saved one stale,
 * so a number alone never proves which process it names.
 */
import { dlopen, FFIType, ptr } from 'bun:ffi';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

/** A process and when it started, which together name it for good. */
export interface ProcessIdentity {
	pid: number;
	/** Null when the start can't be read. */
	start: null | string;
}

const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;

function openKernel32() {
	return dlopen('kernel32.dll', {
		CloseHandle: { args: [FFIType.u64], returns: FFIType.i32 },
		GetProcessTimes: {
			args: [FFIType.u64, FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.ptr],
			returns: FFIType.i32,
		},
		OpenProcess: { args: [FFIType.u32, FFIType.i32, FFIType.u32], returns: FFIType.u64 },
	}).symbols;
}

let kernel32: ReturnType<typeof openKernel32> | undefined;

/** Open a Windows process for reading, hand it to `read`, and close it again. */
export function withWindowsProcess<T>(pid: number, read: (handle: bigint) => T): null | T {
	kernel32 ??= openKernel32();
	const handle = kernel32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
	if (handle === 0n) return null;
	try {
		return read(handle);
	} finally {
		kernel32.CloseHandle(handle);
	}
}

function windowsStart(pid: number): null | string {
	return withWindowsProcess(pid, (handle) => {
		const created = new BigUint64Array(1);
		const exited = new BigUint64Array(1);
		const kernelTime = new BigUint64Array(1);
		const userTime = new BigUint64Array(1);
		const read = kernel32?.GetProcessTimes(
			handle,
			ptr(created),
			ptr(exited),
			ptr(kernelTime),
			ptr(userTime),
		);
		// An ended process stays readable while anything holds a handle to it.
		if (!read || exited[0] !== 0n) return null;
		return String(created[0]);
	});
}

/** Ticks since boot, with the boot's own id, since the same count can recur after a restart. */
function linuxStart(pid: number): null | string {
	const stat = readFileSync(`/proc/${String(pid)}/stat`, 'utf8');
	// The command name can hold spaces and parentheses, so count fields from its closing one.
	const ticks = stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19];
	const boot = readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim();
	return ticks ? `${boot}:${ticks}` : null;
}

function psStart(pid: number): null | string {
	const result = spawnSync('ps', ['-o', 'lstart=', '-p', String(pid)], {
		encoding: 'utf8',
		env: { LC_ALL: 'C', PATH: process.env['PATH'] },
	});
	return result.status === 0 ? result.stdout.trim() || null : null;
}

/**
 * Read a live process's start token.
 * @param pid - The process number
 * @returns The token, or null when no such process is running or its start can't be read
 */
export function processStart(pid: number): null | string {
	if (!Number.isSafeInteger(pid) || pid <= 0) return null;
	try {
		if (process.platform === 'win32') return windowsStart(pid);
		return process.platform === 'linux' ? linuxStart(pid) : psStart(pid);
	} catch {
		return null;
	}
}

/** Is this very process still running, and not a later one that was given its number? */
export function isSameProcess({ pid, start }: ProcessIdentity): boolean {
	return start !== null && processStart(pid) === start;
}
