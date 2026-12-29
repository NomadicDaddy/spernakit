/**
 * Account SIDs in full, by asking Windows.
 *
 * SDDL shortens many accounts to two letters: SY for the system, and also LA for the machine's
 * built-in Administrator, whose SID differs from one machine to the next. Only Windows can say which
 * SID such a name stands for here, so no table can replace it.
 *
 * @module windowsSid
 */

import { dlopen, FFIType, type Pointer, ptr, read, toArrayBuffer } from 'bun:ffi';

function openSidFunctions() {
	const { symbols: advapi } = dlopen('advapi32.dll', {
		ConvertSidToStringSidW: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
		ConvertStringSidToSidW: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
	});
	const { symbols: kernel } = dlopen('kernel32.dll', {
		LocalFree: { args: [FFIType.ptr], returns: FFIType.ptr },
	});
	return { advapi, kernel };
}

let sidFunctions: ReturnType<typeof openSidFunctions> | undefined;

/** Text as Windows takes it: UTF-16, ended by a zero. */
function wide(text: string): Uint8Array {
	const bytes = Buffer.from(`${text}\0`, 'utf16le');
	return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

/** The zero-ended UTF-16 text at an address. */
function readWide(at: Pointer): string {
	let units = 0;
	while (read.u16(at, units * 2) !== 0) units += 1;
	return Buffer.from(toArrayBuffer(at, 0, units * 2)).toString('utf16le');
}

/**
 * The full SID that an SDDL account name stands for on this machine.
 *
 * @param name - Two letters, such as LA
 * @returns The SID, or the name itself when Windows doesn't know it, which the parser then refuses
 */
function fullSid(name: string): string {
	sidFunctions ??= openSidFunctions();
	const { advapi, kernel } = sidFunctions;
	// Held for the whole call, so the pointer handed to Windows stays valid.
	const nameBuffer = wide(name);
	const sid = new BigUint64Array(1);
	if (advapi.ConvertStringSidToSidW(ptr(nameBuffer), ptr(sid)) === 0) return name;
	const sidAt = Number(sid[0]) as Pointer;
	try {
		const text = new BigUint64Array(1);
		if (advapi.ConvertSidToStringSidW(sidAt, ptr(text)) === 0) return name;
		const textAt = Number(text[0]) as Pointer;
		try {
			return readWide(textAt);
		} finally {
			kernel.LocalFree(textAt);
		}
	} finally {
		kernel.LocalFree(sidAt);
	}
}

/**
 * Write every short account name in an SDDL text in full: the owner, and the account that closes a
 * plain entry. Two letters anywhere else, such as rights and flags, are left alone.
 *
 * @param sddl - An owner and/or a DACL as SDDL
 * @returns The same text with full SIDs
 */
function withFullSids(sddl: string): string {
	return sddl
		.replace(/^O:([A-Z]{2})(?=[DGS]:|$)/, (_, name: string) => `O:${fullSid(name)}`)
		.replace(/;([A-Z]{2})\)/g, (_, name: string) => `;${fullSid(name)})`);
}

export { readWide, wide, withFullSids };
