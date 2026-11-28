/**
 * Windows file ownership, which Node's stat does not report (its uid is always 0 there).
 *
 * The owner of a directory can always rewrite its permissions, so an owner-only ACL is only a
 * boundary when the owner is the account the app runs as. The owner SID is read through advapi32
 * (GetNamedSecurityInfoW, then ConvertSidToStringSidW). The current account's SID comes from
 * System32's whoami.exe, which every supported Windows ships.
 *
 * @module windowsOwner
 */

import { dlopen, FFIType, type Pointer, ptr, read, toArrayBuffer } from 'bun:ffi';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

import { buildOsChildEnv } from './configSecrets.ts';

const SE_FILE_OBJECT = 1;
const OWNER_SECURITY_INFORMATION = 1;

function openWin32() {
	const advapi = dlopen('advapi32.dll', {
		ConvertSidToStringSidW: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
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
 * The owner SID of a file or directory, as a string such as `S-1-5-21-…`.
 *
 * @param path - The path to inspect; a link is read as itself only if the caller lstat-checked it
 * @returns The owner SID
 * @throws Error naming the path when Windows will not report its owner
 */
function windowsOwnerSid(path: string): string {
	win32 ??= openWin32();
	const owner = new BigUint64Array(1);
	const descriptor = new BigUint64Array(1);
	const status = win32.advapi.GetNamedSecurityInfoW(
		ptr(wide(path)),
		SE_FILE_OBJECT,
		OWNER_SECURITY_INFORMATION,
		ptr(owner),
		null,
		null,
		null,
		ptr(descriptor),
	);
	if (status !== 0)
		throw new Error(`Cannot read the owner of ${path} (Windows error ${String(status)})`);
	try {
		const text = new BigUint64Array(1);
		if (win32.advapi.ConvertSidToStringSidW(Number(owner[0]) as Pointer, ptr(text)) === 0) {
			throw new Error(`Cannot read the owner of ${path} (SID conversion failed)`);
		}
		try {
			return readWide(Number(text[0]) as Pointer);
		} finally {
			win32.kernel.LocalFree(Number(text[0]) as Pointer);
		}
	} finally {
		win32.kernel.LocalFree(Number(descriptor[0]) as Pointer);
	}
}

/**
 * The SID of the account this process runs as, read once from System32's whoami.exe.
 *
 * @returns The current account's SID
 * @throws Error when whoami.exe gives no SID
 */
function currentWindowsSid(): string {
	if (currentSid) return currentSid;
	const whoami = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'whoami.exe');
	// An explicit environment: whoami needs the OS variables, never the application's secrets.
	const result = spawnSync(whoami, ['/user', '/fo', 'csv', '/nh'], {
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

export { currentWindowsSid, windowsOwnerSid };
