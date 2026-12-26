/**
 * Detached background process spawning with log redirection, used by start.ts.
 *
 * Extracted from scripts/start.ts.
 */
import { spawn } from 'node:child_process';
import path from 'node:path';

import type { LaunchedService } from './stop-launched.ts';

import { writePidFile } from './pid-files.ts';
import { scrubbedChildPath } from './scrubbed-child.ts';

const CHILD_ENV_KEYS = [
	'APP_SLUG',
	'APP_VERSION',
	'APPDATA',
	'APPDATA_ROOT',
	'BACKEND_PORT',
	'BACKUPS_ROOT',
	'BUN_INSTALL',
	'COMSPEC',
	'CONFIG_DIR',
	'FRONTEND_PORT',
	'HOME',
	'LOCALAPPDATA',
	'NODE_ENV',
	'PATH',
	'PATHEXT',
	'Path',
	'PROGRAMDATA',
	'PROGRAMFILES',
	'PROGRAMFILES(X86)',
	'PSMODULEPATH',
	'SYSTEMDRIVE',
	'SYSTEMROOT',
	'TEMP',
	'TMP',
	'USERPROFILE',
	'WINDIR',
] as const;

/**
 * Build a minimal environment for child processes instead of inheriting every
 * parent variable, which may include unrelated operator or CI secrets.
 */
function createChildEnv(): NodeJS.ProcessEnv {
	const env: NodeJS.ProcessEnv = {};

	for (const key of CHILD_ENV_KEYS) {
		const value = process.env[key];
		if (value !== undefined) {
			env[key] = value;
		}
	}

	return env;
}

/**
 * Spawn a detached supervisor that scrubs child output before appending it to log files.
 */
export function spawnBackground(
	logsDir: string,
	name: string,
	command: string,
	args: string[],
	cwd: string,
): LaunchedService | null {
	const repoRoot = path.resolve(import.meta.dirname, '../../..');
	const proc = spawn('bun', [scrubbedChildPath, repoRoot, logsDir, name, cwd, command, ...args], {
		cwd,
		detached: true,
		env: createChildEnv(),
		stdio: 'ignore',
		windowsHide: true,
	});

	if (!proc.pid) {
		console.error(`   ❌ Failed to start ${name}`);
		return null;
	}

	// Detach from parent — parent can exit without killing children
	proc.unref();

	return { name, pid: proc.pid, start: writePidFile(logsDir, name, proc.pid) };
}
