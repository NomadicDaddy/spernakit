/**
 * Pure parsing of a Windows DACL in SDDL, so every entry is accounted for (Roger #70376).
 *
 * The DACL is split into its top-level entries by bracket depth, not by a pattern that silently
 * skips what it cannot match. An entry is classified only when it is a plain allow (`A`) or deny
 * (`D`) entry of exactly six fields. Anything else, such as a conditional or object entry, is
 * returned as unclassified, so a caller can refuse it or report it.
 *
 * @module windowsDaclParse
 */

/**
 * SDDL's two-letter aliases for the SIDs that are the same on every machine. What windowsAccess.ts
 * reads has full SIDs already (windowsSid.ts); this is for SDDL text from anywhere else.
 */
const SDDL_ALIASES: Readonly<Record<string, string>> = {
	AN: 'S-1-5-7',
	AU: 'S-1-5-11',
	BA: 'S-1-5-32-544',
	BG: 'S-1-5-32-546',
	BU: 'S-1-5-32-545',
	CG: 'S-1-3-1',
	CO: 'S-1-3-0',
	IU: 'S-1-5-4',
	LS: 'S-1-5-19',
	NS: 'S-1-5-20',
	OW: 'S-1-3-4',
	PU: 'S-1-5-32-547',
	SY: 'S-1-5-18',
	WD: 'S-1-1-0',
};

interface DaclEntry {
	flags: string;
	rights: string;
	sid: string;
	type: 'A' | 'D';
}

interface ParsedDacl {
	entries: DaclEntry[];
	protected: boolean;
	/** The text of every entry that is not a plain six-field allow or deny entry. */
	unclassified: string[];
}

/**
 * A SID from an SDDL account field: the SID itself, or the SID of a well-known alias.
 *
 * @param token - The account field
 * @returns The SID
 * @throws Error for an alias this module does not know
 */
function toSid(token: string): string {
	if (token.startsWith('S-1-')) return token;
	const sid = SDDL_ALIASES[token];
	if (!sid) throw new Error(`Unrecognized SDDL account alias ${token}`);
	return sid;
}

/**
 * An ACE list that is nothing but bracketed entries, back to back, with balanced brackets nested at
 * most two levels inside an entry (enough for a conditional entry's expression). Anything else,
 * such as text between or after entries, a stray or missing bracket, or deeper nesting, is
 * malformed, and the whole DACL then counts as unclassified (Roger #70415).
 */
const WELL_FORMED_LIST = /^(?:\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*\))*$/;

/** The text inside each top-level `(...)` of an ACE list, by bracket depth. */
function topLevelEntries(list: string): string[] {
	const entries: string[] = [];
	let depth = 0;
	let start = 0;
	for (let at = 0; at < list.length; at += 1) {
		const char = list[at];
		if (char === '(' && depth++ === 0) start = at + 1;
		if (char === ')' && --depth === 0) entries.push(list.slice(start, at));
	}
	return entries;
}

/** One capture group of a match, or '' when it did not take part. */
function group(match: RegExpExecArray, index: number): string {
	return match[index] ?? '';
}

/** The SID of an account field, or null when it is neither a SID nor a known alias. */
function accountSid(account: string): null | string {
	if (!/^S-1-[\d-]+$|^[A-Z]{2}$/.test(account)) return null;
	try {
		return toSid(account);
	} catch {
		return null;
	}
}

function classify(text: string): DaclEntry | null {
	const fields = /^([AD]);([A-Z]*);([^;()]*);[^;()]*;[^;()]*;([^;()]+)$/.exec(text);
	if (!fields) return null;
	const sid = accountSid(group(fields, 4));
	if (!sid) return null;
	return {
		flags: group(fields, 2),
		rights: group(fields, 3),
		sid,
		type: group(fields, 1) === 'A' ? 'A' : 'D',
	};
}

/** The DACL flags (such as `PAI`) and the ACE list that follows them. */
function splitHeader(sddl: string): { flags: string; list: string } {
	const header = /^D:([A-Z]*)/.exec(sddl);
	if (!header) return { flags: '', list: sddl };
	return { flags: group(header, 1), list: sddl.slice(header[0].length) };
}

/**
 * Parse a DACL-only SDDL string (`D:<flags>(...)(...)`).
 *
 * @param sddl - The DACL as SDDL
 * @returns The protection flag, each classified entry, and the text of every unclassified one
 */
function parseDacl(sddl: string): ParsedDacl {
	const { flags, list } = splitHeader(sddl);
	const entries: DaclEntry[] = [];
	// A list that is not consumed in full by well-formed entries fails closed as a whole.
	const unclassified: string[] = WELL_FORMED_LIST.test(list) ? [] : [`malformed DACL: ${list}`];
	for (const text of topLevelEntries(list)) {
		const entry = classify(text);
		if (entry) entries.push(entry);
		else unclassified.push(text);
	}
	return { entries, protected: flags.includes('P'), unclassified };
}

/**
 * Confirm a DACL gives `sid` alone access: protected from inheritance, at least one entry, every
 * entry an allow entry for `sid`, and nothing unclassified.
 *
 * @param sddl - The DACL as SDDL
 * @param sid - The only account that may appear
 * @param path - The file or directory, for the error message
 * @throws Error naming the path when the DACL is broader or holds an entry it cannot classify
 */
function verifyPrivateDacl(sddl: string, sid: string, path: string): void {
	const dacl = parseDacl(sddl);
	if (dacl.unclassified.length > 0) {
		throw new Error(
			`Cannot confirm who can reach ${path}: it has an access entry this check cannot classify`,
		);
	}
	if (dacl.entries.some((entry) => entry.type === 'D' && entry.sid === sid)) {
		throw new Error(`Access to ${path} is partly denied to this account itself (${sid})`);
	}
	const onlyThisAccount =
		dacl.protected &&
		dacl.entries.length > 0 &&
		dacl.entries.every((entry) => entry.type === 'A' && entry.sid === sid);
	if (!onlyThisAccount) {
		throw new Error(`Access to ${path} remains broader than this account (${sid})`);
	}
}

export { parseDacl, toSid, verifyPrivateDacl };
export type { DaclEntry, ParsedDacl };
