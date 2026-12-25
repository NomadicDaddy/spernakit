import { spawnSync } from 'node:child_process';
import { statSync } from 'node:fs';
import { userInfo } from 'node:os';

import { system32Program } from '../../backend/src/config/configSecrets.ts';

/** Whether only the current account can reach a file, as the operating system reports it. */
export function isOwnerOnly(filePath: string): boolean {
	if (process.platform !== 'win32') return (statSync(filePath).mode & 0o077) === 0;
	const acl = spawnSync(system32Program('icacls.exe'), [filePath], {
		encoding: 'utf8',
		windowsHide: true,
	});
	if (acl.status !== 0) throw new Error(`Could not read the permissions of ${filePath}`);
	const identities = acl.stdout
		.replace(filePath, '')
		.split(/\r?\n/)
		.map((line) =>
			line
				.trim()
				.match(/^(.+?):\(/)?.[1]
				?.toLowerCase(),
		)
		.filter((identity) => identity !== undefined);
	const owner = `\\${userInfo().username.toLowerCase()}`;
	return identities.length > 0 && identities.every((identity) => identity.endsWith(owner));
}
