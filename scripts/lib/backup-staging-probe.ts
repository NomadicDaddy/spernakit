/**
 * Probes for test-backup-staging: an owner-only check that reads the real permissions (POSIX mode
 * bits, or the Windows ACL through icacls), a way to give a directory broad access first, and a
 * watcher that records every name that appears in the backup directory while a job runs.
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, type FSWatcher, readdirSync, statSync, watch } from 'node:fs';
import { userInfo } from 'node:os';
import { basename } from 'node:path';

import { buildOsChildEnv, system32Program } from '../../backend/src/config/configSecrets.ts';

/** The Everyone group's well-known SID, so the grant works on any Windows display language. */
const EVERYONE_SID = '*S-1-1-0';

function icacls(args: string[]): string {
	const result = spawnSync(system32Program('icacls.exe'), args, {
		encoding: 'utf8',
		env: buildOsChildEnv(),
		windowsHide: true,
	});
	if (result.status !== 0)
		throw new Error(`icacls ${args.join(' ')} exited ${String(result.status)}`);
	return result.stdout;
}

/** True when only the current user can reach `path`. */
export function isOwnerOnly(path: string): boolean {
	if (process.platform !== 'win32') return (statSync(path).mode & 0o777) === 0o700;
	const user = userInfo().username.toLowerCase();
	const identities = icacls([path])
		.split(/\r?\n/)
		.map((line, index) => (index === 0 ? line.replace(path, '') : line).trim())
		.map((line) => /^(.+?):\(/.exec(line)?.[1]?.toLowerCase())
		.filter((identity): identity is string => identity !== undefined);
	return (
		identities.length > 0 &&
		identities.every((identity) => identity === user || identity.endsWith(`\\${user}`))
	);
}

/** Give `dir` broad access first: mode 0o777, or an inheritable Everyone grant on Windows. */
export function makePermissive(dir: string): void {
	if (process.platform === 'win32') {
		icacls([dir, '/grant', `${EVERYONE_SID}:(OI)(CI)F`]);
		return;
	}
	chmodSync(dir, 0o777);
}

/** Every name the watcher saw appear in the directory, plus the directory's entries at the end. */
interface DirectoryRecord {
	stop: () => Promise<string[]>;
}

/**
 * Record each name that appears in `dir` (not recursively) until stop() is awaited.
 *
 * @param dir - The backup directory
 * @returns The recorder
 */
export function recordNames(dir: string): DirectoryRecord {
	const seen = new Set<string>();
	// On Linux, a change to the watched directory itself (the owner-only chmod each job makes
	// before it stages) is reported with the directory's own name. That is not an entry in it.
	const self = basename(dir);
	const watcher: FSWatcher = watch(dir, (_event, name) => {
		if (name && name.toString() !== self) seen.add(name.toString());
	});
	return {
		stop: async () => {
			await Bun.sleep(250);
			watcher.close();
			for (const name of readdirSync(dir)) seen.add(name);
			return [...seen].sort();
		},
	};
}
