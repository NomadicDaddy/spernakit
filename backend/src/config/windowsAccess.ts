/**
 * Windows ownership and access, by SID rather than by account name.
 *
 * Node's stat reports no owner on Windows, and icacls prints names, which another principal can
 * share. So the owner and the DACL are read as SDDL through advapi32 (GetNamedSecurityInfoW, then
 * ConvertSecurityDescriptorToStringSecurityDescriptorW over bun:ffi), and every comparison is made
 * on SIDs. The current account's SID comes from windowsPrograms.ts.
 *
 * @module windowsAccess
 */

import { dlopen, FFIType, type Pointer, ptr, read, toArrayBuffer } from 'bun:ffi';
import { rmSync } from 'node:fs';
import { toNamespacedPath } from 'node:path';

import { parseDacl, toSid, verifyPrivateDacl } from './windowsDaclParse.ts';
import { currentWindowsSid, icacls } from './windowsPrograms.ts';

const SE_FILE_OBJECT = 1;
const OWNER_SECURITY_INFORMATION = 1;
const DACL_SECURITY_INFORMATION = 4;
const SDDL_REVISION_1 = 1;
const GENERIC_WRITE = 0x40000000;
const CREATE_NEW = 1;
const FILE_ATTRIBUTE_NORMAL = 0x80;
const FILE_FLAG_OPEN_REPARSE_POINT = 0x00200000;
const INVALID_HANDLE = -1n;

function openAdvapi() {
	return dlopen('advapi32.dll', {
		ConvertSecurityDescriptorToStringSecurityDescriptorW: {
			args: [FFIType.ptr, FFIType.u32, FFIType.u32, FFIType.ptr, FFIType.ptr],
			returns: FFIType.i32,
		},
		ConvertStringSecurityDescriptorToSecurityDescriptorW: {
			args: [FFIType.ptr, FFIType.u32, FFIType.ptr, FFIType.ptr],
			returns: FFIType.i32,
		},
		GetNamedSecurityInfoW: {
			args: [
				FFIType.ptr,
				FFIType.u32,
				FFIType.u32,
				FFIType.ptr,
				FFIType.ptr,
				FFIType.ptr,
				FFIType.ptr,
				FFIType.ptr,
			],
			returns: FFIType.u32,
		},
	}).symbols;
}

function openKernel() {
	return dlopen('kernel32.dll', {
		CloseHandle: { args: [FFIType.i64], returns: FFIType.i32 },
		CreateFileW: {
			args: [
				FFIType.ptr,
				FFIType.u32,
				FFIType.u32,
				FFIType.ptr,
				FFIType.u32,
				FFIType.u32,
				FFIType.ptr,
			],
			returns: FFIType.i64,
		},
		LocalFree: { args: [FFIType.ptr], returns: FFIType.ptr },
	}).symbols;
}

function openWin32() {
	return { advapi: openAdvapi(), kernel: openKernel() };
}

let win32: ReturnType<typeof openWin32> | undefined;

function wide(text: string): Uint8Array {
	const bytes = Buffer.from(`${text}\0`, 'utf16le');
	return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

function readWide(at: Pointer): string {
	let units = 0;
	while (read.u16(at, units * 2) !== 0) units += 1;
	return Buffer.from(toArrayBuffer(at, 0, units * 2)).toString('utf16le');
}

/**
 * Read part of a path's security descriptor as SDDL.
 *
 * @param path - The path to inspect
 * @param info - OWNER_SECURITY_INFORMATION and/or DACL_SECURITY_INFORMATION
 * @returns The SDDL text, such as `O:S-1-5-21-…D:P(A;OICI;FA;;;S-1-5-21-…)`
 * @throws Error naming the path when Windows will not report it
 */
function securitySddl(path: string, info: number): string {
	win32 ??= openWin32();
	// Held for the whole call, so the pointer handed to Windows stays valid.
	const pathBuffer = wide(path);
	const descriptor = new BigUint64Array(1);
	const status = win32.advapi.GetNamedSecurityInfoW(
		ptr(pathBuffer),
		SE_FILE_OBJECT,
		info,
		null,
		null,
		null,
		null,
		ptr(descriptor),
	);
	if (status !== 0) {
		throw new Error(`Cannot read the security of ${path} (Windows error ${String(status)})`);
	}
	const descriptorAt = Number(descriptor[0]) as Pointer;
	try {
		const text = new BigUint64Array(1);
		const converted = win32.advapi.ConvertSecurityDescriptorToStringSecurityDescriptorW(
			descriptorAt,
			SDDL_REVISION_1,
			info,
			ptr(text),
			null,
		);
		if (converted === 0) throw new Error(`Cannot read the security of ${path} (SDDL failed)`);
		const textAt = Number(text[0]) as Pointer;
		try {
			return readWide(textAt);
		} finally {
			win32.kernel.LocalFree(textAt);
		}
	} finally {
		win32.kernel.LocalFree(descriptorAt);
	}
}

/**
 * The owner SID of a file or directory.
 *
 * @param path - The path to inspect; a link is read as itself only if the caller lstat-checked it
 * @returns The owner SID
 */
function windowsOwnerSid(path: string): string {
	const owner = /^O:([^:]+?)(?=[DGS]:|$)/.exec(securitySddl(path, OWNER_SECURITY_INFORMATION));
	if (!owner?.[1]) throw new Error(`Cannot read the owner of ${path}`);
	return toSid(owner[1]);
}

/**
 * A directory's DACL as SDDL text.
 *
 * @param path - The directory to inspect
 * @returns The DACL, such as `D:AI(A;OICIID;FA;;;SY)…`
 */
function windowsDaclSddl(path: string): string {
	return securitySddl(path, DACL_SECURITY_INFORMATION);
}

/**
 * Make a file or directory reachable by this account alone, by SID. It grants this SID full
 * control, cuts inheritance, removes every other SID's entries, then reads the DACL back: it must be
 * protected, hold this SID and no other, and contain no entry the parser cannot classify.
 *
 * The SID is read before anything changes, so a failed lookup leaves the path as it was. The grant
 * comes first, because this account may have nothing but inherited access (an elevated terminal
 * created the file): once that is gone, no later step could give it back.
 *
 * @param path - The path to repair
 * @param kind - A directory's grant also covers what is created in it later
 * @throws Error naming the path when the DACL does not end up this account's alone
 */
function makeWindowsPathPrivate(path: string, kind: 'directory' | 'file'): void {
	const sid = currentWindowsSid();
	const inheritance = kind === 'directory' ? '(OI)(CI)' : '';
	icacls([path, '/grant:r', `*${sid}:${inheritance}F`]);
	icacls([path, '/inheritance:r']);
	for (const other of new Set(
		parseDacl(windowsDaclSddl(path)).entries.map((entry) => entry.sid),
	)) {
		if (other !== sid) icacls([path, '/remove', `*${other}`]);
	}
	// Every entry must be classified and be this account's: an entry the parser cannot read refuses.
	assertWindowsPrivate(path);
}

/**
 * Confirm a file or directory is reachable by this account alone, by SID, and inherits nothing.
 *
 * @param path - The path to inspect
 * @throws Error naming the path when its DACL is broader or holds an entry it cannot classify
 */
function assertWindowsPrivate(path: string): void {
	verifyPrivateDacl(windowsDaclSddl(path), currentWindowsSid(), path);
}

/** A security descriptor that lets this account alone in. The caller frees it with LocalFree. */
function ownerOnlyDescriptor(path: string): bigint {
	win32 ??= openWin32();
	const sddl = wide(`D:P(A;;FA;;;${currentWindowsSid()})`);
	const descriptor = new BigUint64Array(1);
	const converted = win32.advapi.ConvertStringSecurityDescriptorToSecurityDescriptorW(
		ptr(sddl),
		SDDL_REVISION_1,
		ptr(descriptor),
		null,
	);
	if (converted === 0) throw new Error(`Cannot prepare the permissions of ${path}`);
	return descriptor[0] ?? 0n;
}

/**
 * Create a new, empty file that this account alone can open. Windows applies the DACL as it creates
 * the file, so there is no moment when the folder's own permissions let another account open it.
 *
 * @param path - The file to create; it must not exist
 * @throws Error naming the path when it can't be created or its DACL can't be confirmed; a file this
 *   call created is removed again
 */
function createWindowsPrivateFile(path: string): void {
	win32 ??= openWin32();
	const descriptorAt = ownerOnlyDescriptor(path);
	try {
		const name = wide(toNamespacedPath(path));
		// SECURITY_ATTRIBUTES: its size, the descriptor, and a handle no child process inherits.
		const attributes = new BigUint64Array([24n, descriptorAt, 0n]);
		const handle = win32.kernel.CreateFileW(
			ptr(name),
			GENERIC_WRITE,
			0,
			ptr(attributes),
			CREATE_NEW,
			// A link at this path is refused as existing, never followed to create its target.
			FILE_ATTRIBUTE_NORMAL | FILE_FLAG_OPEN_REPARSE_POINT,
			null,
		);
		if (handle === INVALID_HANDLE) {
			throw new Error(`Cannot create ${path}: it exists, or its folder can't be written to`);
		}
		win32.kernel.CloseHandle(handle);
	} finally {
		win32.kernel.LocalFree(Number(descriptorAt) as Pointer);
	}
	try {
		assertWindowsPrivate(path);
	} catch (err) {
		rmSync(path, { force: true });
		throw new Error(
			`Cannot limit ${path} to this account, so it was removed. Its drive may not support file permissions, as with FAT and exFAT.`,
			{ cause: err },
		);
	}
}

export {
	assertWindowsPrivate,
	createWindowsPrivateFile,
	makeWindowsPathPrivate,
	windowsDaclSddl,
	windowsOwnerSid,
};
