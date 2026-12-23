#!/usr/bin/env bun
/**
 * Turn a finished backup into a plain SQLite database file, with the app stopped.
 *
 * The restore in the app needs a running server and a SYSOP sign-in. This is the way back when
 * there is neither: it needs only the backup, the config file with the key that encrypted it, and
 * somewhere to write.
 *
 * Usage: bun run db:backup:export <backup file name> <new database file>
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';

import { initializeConfig } from '../backend/src/config/configLoader.ts';
import { getAppSlug, loadDefaults, projectRoot } from '../backend/src/config/configUtils.ts';
import { exportBackupSnapshot } from './lib/backup-export.ts';

const HELP = `Usage: bun run db:backup:export <backup file name> <new database file>

Decrypts and decompresses a backup from the backup directory, checks its integrity and writes it as
a plain SQLite database. It needs no running server. The key is read from the app's config:
security.backupEncryptionKey, then security.backupEncryptionKeyPrevious.

It never overwrites a file, and writes nothing if the backup can't be read or fails its check.
The new file is not encrypted. See "Rollback and Recovery" in docs/template/DEPLOYMENT.md.`;

async function main(): Promise<void> {
	const args = process.argv.slice(2);
	if (args.includes('--help') || args.includes('-h')) {
		console.log(HELP);
		return;
	}
	const [backup, output] = args;
	if (!backup || !output || args.length !== 2) throw new Error(HELP);

	// Loading a missing config creates one with new keys, which can't read any existing backup.
	const configPath = join(projectRoot, 'config', `${getAppSlug(loadDefaults())}.json`);
	if (!existsSync(configPath)) {
		throw new Error(`${configPath} is missing. Put back the config this backup was made with.`);
	}
	initializeConfig();
	console.log(`[OK] wrote ${await exportBackupSnapshot(backup, output)}`);
}

try {
	await main();
	process.exit(0);
} catch (err) {
	console.error(err instanceof Error ? err.message : String(err));
	process.exit(1);
}
