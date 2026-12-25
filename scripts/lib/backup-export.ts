/**
 * The work behind `scripts/export-backup-snapshot.ts`: one finished backup in, one plain SQLite
 * file out, through the same decrypt, decompress and integrity code as the app's own restore.
 */
import { chmodSync, constants, copyFileSync, existsSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';

import {
	assertWindowsPrivate,
	createWindowsPrivateFile,
} from '../../backend/src/config/windowsAccess.ts';
import { verifyDatabaseIntegrity } from '../../backend/src/services/backup/backupIntegrityService.ts';
import { getBackupDirectory } from '../../backend/src/services/backup/backupLifecycleService.ts';
import {
	prepareForRestore,
	validateBackupPath,
} from '../../backend/src/services/backup/backupRestoreHelpers.ts';
import { openStagingArea } from '../../backend/src/services/backup/backupStaging.ts';

/** Refuse an output that exists, or whose leftover sidecars SQLite would replay into it. */
function assertNewOutput(output: string): void {
	for (const path of [output, `${output}-wal`, `${output}-shm`]) {
		if (existsSync(path)) throw new Error(`${path} already exists. Move it away first.`);
	}
}

/**
 * Copy the checked database to its new path on Windows. A copied file would take the permissions of
 * its folder, so an empty file that only this account can open is created first. The copy keeps that
 * file's permissions, and they are read back before the export counts as written.
 */
function publishOnWindows(rawPath: string, output: string): void {
	createWindowsPrivateFile(output);
	try {
		copyFileSync(rawPath, output);
		assertWindowsPrivate(output);
	} catch (err) {
		rmSync(output, { force: true });
		throw err;
	}
}

/** Copy the checked database to its new path, readable by its owner only, or leave nothing. */
function publish(rawPath: string, output: string): void {
	if (process.platform === 'win32') {
		publishOnWindows(rawPath, output);
		return;
	}
	// The staged copy's mode carries over, so the new file is never readable by anyone else.
	chmodSync(rawPath, 0o600);
	try {
		copyFileSync(rawPath, output, constants.COPYFILE_EXCL);
	} catch (err) {
		const code = (err as NodeJS.ErrnoException).code;
		if (code !== 'EEXIST') rmSync(output, { force: true });
		throw err;
	}
}

/**
 * Write a backup out as a plain SQLite database.
 *
 * @param backup - The backup's file name in the configured backup directory
 * @param outputPath - The database file to create; it must not exist
 * @returns The absolute path written
 * @throws Error when the backup can't be read or fails its integrity check, or the output exists
 */
async function exportBackupSnapshot(backup: string, outputPath: string): Promise<string> {
	const output = resolve(outputPath);
	const source = resolve(getBackupDirectory(), backup);
	const valid = validateBackupPath(source);
	if (!valid.valid) throw new Error(valid.error);
	assertNewOutput(output);

	const staging = openStagingArea();
	try {
		// A backup that is already plain is copied too, so nothing below touches the original.
		const staged = staging.path('export.db');
		const prepared = await prepareForRestore(source, staging);
		if (prepared.error) {
			const hint = source.endsWith('.enc')
				? ' Check that security.backupEncryptionKey or backupEncryptionKeyPrevious is the key it was made with.'
				: '';
			throw new Error(`Could not read ${backup}: ${prepared.error}.${hint}`);
		}
		copyFileSync(prepared.rawPath, staged);

		const integrity = verifyDatabaseIntegrity(staged, 'full');
		if (!integrity.healthy) {
			throw new Error(`${backup} failed its integrity check: ${integrity.message}`);
		}
		publish(staged, output);
		return output;
	} finally {
		staging.dispose();
	}
}

export { exportBackupSnapshot };
