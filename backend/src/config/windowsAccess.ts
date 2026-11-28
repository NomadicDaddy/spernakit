/**
 * Windows ownership and access, by SID rather than by account name.
 *
 * Node's stat reports no owner on Windows, and icacls prints names, which another principal can
 * share. So the owner and the DACL are read as SDDL through advapi32 (GetNamedSecurityInfoW, then
 * ConvertSecurityDescriptorToStringSecurityDescriptorW over bun:ffi), and every comparison is made
 * on SIDs. The current account's SID comes from System32's whoami.exe.
 *
 * @module windowsAccess
 */

import { dlopen, FFIType, type Pointer, ptr, read, toArrayBuffer } from 'bun:ffi';
import { spawnSync } from 'node:child_process';

import { buildOsChildEnv, system32Program } from './configSecrets.ts';
import { parseDacl, toSid, verifyPrivateDacl } from './windowsDaclParse.ts';

const SE_FILE_OBJECT = 1;
const OWNER_SECURITY_INFORMATION = 1;
const DACL_SECURITY_INFORMATION = 4;
const SDDL_REVISION_1 = 1;

function openWin32() {
	const advapi = dlopen('advapi32.dll', {
		ConvertSecurityDescriptorToStringSecurityDescriptorW: {
			args: [FFIType.ptr, FFIType.u32, FFIType.u32, FFIType.ptr, FFIType.ptr],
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
	});
	const kernel = dlopen('kernel32.dll', {
		LocalFree: { args: [FFIType.ptr], returns: FFIType.ptr },
	});
	return { advapi: advapi.symbols, kernel: kernel.symbols };
}

let win32: ReturnType<typeof openWin32> | undefined;
let currentSid: string | undefined;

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
 * The SID of the account this process runs as, read once from System32's whoami.exe.
 *
 * @returns The current account's SID
 * @throws Error when whoami.exe gives no SID
 */
function currentWindowsSid(): string {
	if (currentSid) return currentSid;
	// An explicit environment: whoami needs the OS variables, never the application's secrets.
	const result = spawnSync(system32Program('whoami.exe'), ['/user', '/fo', 'csv', '/nh'], {
		encoding: 'utf8',
		env: buildOsChildEnv(),
		windowsHide: true,
	});
	const sid = /"(S-1-[\d-]+)"\s*$/.exec(result.stdout.trim())?.[1];
	if (result.status !== 0 || !sid) {
		throw new Error(
			`Cannot read the current account's SID (whoami exit ${String(result.status)})`,
		);
	}
	currentSid = sid;
	return sid;
}

function icacls(args: string[]): void {
	// System32's icacls, never a bare name, and the OS variables only, never the app's secrets.
	const result = spawnSync(system32Program('icacls.exe'), args, {
		encoding: 'utf8',
		env: buildOsChildEnv(),
		windowsHide: true,
	});
	if (result.status !== 0) {
		throw new Error(`Unable to secure ${args[0] ?? ''} (icacls exit ${String(result.status)})`);
	}
}

/**
 * Make a directory reachable by this account alone, by SID. It grants this SID full control,
 * cuts inheritance, removes every other SID's entries, then reads the DACL back: it must be
 * protected, hold this SID and no other, and contain no entry the parser cannot classify.
 *
 * @param path - A directory that this account owns (checked by the caller first)
 * @throws Error naming the path when the DACL does not end up this account's alone
 */
function makeWindowsDirectoryPrivate(path: string): void {
	const sid = currentWindowsSid();
	icacls([path, '/grant:r', `*${sid}:(OI)(CI)F`]);
	icacls([path, '/inheritance:r']);
	for (const other of new Set(
		parseDacl(windowsDaclSddl(path)).entries.map((entry) => entry.sid),
	)) {
		if (other !== sid) icacls([path, '/remove', `*${other}`]);
	}
	// Every entry must be classified and be this account's: an entry the parser cannot read refuses.
	verifyPrivateDacl(windowsDaclSddl(path), sid, path);
}

export { currentWindowsSid, makeWindowsDirectoryPrivate, windowsDaclSddl, windowsOwnerSid };
