/**
 * The two System32 programs behind Windows access control: whoami.exe for this account's SID, and
 * icacls.exe to change permissions. Each starts by its full path, never by a bare name.
 *
 * @module windowsPrograms
 */

import { spawnSync } from 'node:child_process';

import { buildOsChildEnv, system32Program } from './configSecrets.ts';

let currentSid: string | undefined;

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
	// A program that couldn't start has no output at all, so the status is read first.
	const sid =
		result.status === 0 ? /"(S-1-[\d-]+)"\s*$/.exec(result.stdout.trim())?.[1] : undefined;
	if (!sid) {
		throw new Error(
			`Cannot read the current account's SID (whoami exit ${String(result.status)})`,
		);
	}
	currentSid = sid;
	return sid;
}

/**
 * Change a path's permissions with System32's icacls.exe.
 *
 * @param args - The path first, then what to change
 * @throws Error naming the path when icacls fails
 */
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

export { currentWindowsSid, icacls };
