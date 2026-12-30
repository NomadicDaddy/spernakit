/** Real production starts for test-first-sign-ins.ts, each a process of its own. */
import { Database } from 'bun:sqlite';
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import type { AppConfig } from '../../backend/src/config/configSchema.ts';

import { generateHexKey, generateSecureKey } from './crypto-keys.ts';
import { REPO_ROOT, type Run, writeConfig } from './regression/instance.ts';
import { scrubbedEnv } from './regression/scrubbed-env.ts';

const DB_FILE = 'first-sign-ins.db';

/** The isolated instance of the regression suite, turned into a production installation. */
function freePort(): number {
	const server = Bun.serve({ fetch: () => new Response(), port: 0 });
	const { port } = server;
	void server.stop(true);
	return port ?? 0;
}

function writeProductionConfig(run: Run, folder: string): void {
	writeConfig(run, freePort(), 'https://app.test', DB_FILE);
	const path = join(run.configDir, `${run.slug}.json`);
	const written = JSON.parse(readFileSync(path, 'utf8')) as AppConfig;
	written.rateLimit.enabled = true;
	written.server.nodeEnv = 'production';
	written.security.applicationApiKey = generateSecureKey();
	written.security.backupEncryptionKey = generateHexKey();
	written.security.cookieSecure = true;
	written.security.firstSignInsFolder = folder;
	written.security.bcryptRounds = 10;
	writeFileSync(path, JSON.stringify(written));
}

/** Start the real backend and return its exit code, its console and its log file. */
export function start(
	run: Run,
	folder: string,
): { console: string; log: string; status: null | number } {
	for (const name of readdirSync(run.dir)) {
		if (name.endsWith('.log')) rmSync(join(run.dir, name));
	}
	writeProductionConfig(run, folder);
	const child = spawnSync(
		process.execPath,
		[join(import.meta.dir, 'first-sign-ins-probe.ts'), run.configDir],
		{
			cwd: REPO_ROOT,
			encoding: 'utf8',
			env: scrubbedEnv(),
			timeout: 60_000,
			windowsHide: true,
		},
	);
	const logs = readdirSync(run.dir).filter((name) => name.endsWith('.log'));
	return {
		console: `${child.stdout}${child.stderr}`,
		log: logs.map((name) => readFileSync(join(run.dir, name), 'utf8')).join(''),
		status: child.status,
	};
}

export function accountsOf(run: Run): { hash: string; mustChange: number; username: string }[] {
	const db = new Database(join(run.dir, DB_FILE), { readonly: true });
	try {
		return db
			.query<{ hash: string; mustChange: number; username: string }, []>(
				'SELECT username, password_hash AS hash, requires_password_change AS mustChange FROM users',
			)
			.all();
	} finally {
		db.close();
	}
}
