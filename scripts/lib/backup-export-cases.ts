/**
 * Offline export cases for test-backup-staging: `bun run db:backup:export` is the way back when
 * there is no running app to restore through.
 * 19. An encrypted archive becomes a plain SQLite file that holds its rows, and the archive itself
 *     is unchanged. The previous key is tried when the current one doesn't fit.
 * 20. With neither key right, with an archive whose contents are not a database, or with an output
 *     (or a leftover `-wal`) already there, it refuses, writes no output and leaves staging empty.
 */
import { Database } from 'bun:sqlite';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { getConfig } from '../../backend/src/config/configLoader.ts';
import { encryptBackupFile } from '../../backend/src/services/backup/backupEncryptionService.ts';
import { exportBackupSnapshot } from './backup-export.ts';
import { type RecoveryContext } from './backup-staging-recovery-cases.ts';

const WRONG_KEY = 'c3'.repeat(32);

/** The message an export refused with, or null when it went through. */
function refusal(archive: string, output: string): Promise<null | string> {
	return exportBackupSnapshot(archive, output).then(
		() => null,
		(err: unknown) => (err instanceof Error ? err.message : String(err)),
	);
}

/** 19. The exported file opens as SQLite and holds the archive's rows. */
async function exportsRows(ctx: RecoveryContext, archive: string): Promise<void> {
	const { security } = getConfig();
	const before = readFileSync(join(ctx.backupDir, archive));
	const output = join(ctx.tmp, 'exported.db');
	const key = security.backupEncryptionKey;
	const previous = security.backupEncryptionKeyPrevious;
	security.backupEncryptionKey = WRONG_KEY;
	security.backupEncryptionKeyPrevious = key;
	try {
		await exportBackupSnapshot(archive, output);
	} finally {
		security.backupEncryptionKey = key;
		if (previous) security.backupEncryptionKeyPrevious = previous;
		else delete security.backupEncryptionKeyPrevious;
	}
	const db = new Database(output, { readonly: true });
	try {
		const rows = db.query('SELECT email FROM users').all() as { email: string }[];
		ctx.assert(
			rows.some((row) => row.email === 'kept@example.com'),
			`19: the exported database holds the rows, got ${rows.map((r) => r.email).join(',')}`,
		);
	} finally {
		db.close();
	}
	ctx.assert(
		readFileSync(join(ctx.backupDir, archive)).equals(before),
		'19: the archive is unchanged',
	);
	ctx.assert(ctx.stagedLeft().length === 0, '19: staging is empty after the export');

	const exported = readFileSync(output);
	const again = await refusal(archive, output);
	ctx.assert(
		again?.includes('already exists') === true && readFileSync(output).equals(exported),
		`20: an existing output is refused and kept, got ${String(again)}`,
	);
	rmSync(output);
}

/** 20. Every refusal says why and leaves no output. */
async function refusesCleanly(ctx: RecoveryContext, archive: string): Promise<void> {
	const { security } = getConfig();
	const output = join(ctx.tmp, 'refused.db');
	const saved = { ...security };
	security.backupEncryptionKey = WRONG_KEY;
	delete security.backupEncryptionKeyPrevious;
	const wrongKey = await refusal(archive, output);
	Object.assign(security, saved);
	ctx.assert(
		wrongKey?.includes('backupEncryptionKey') === true && !existsSync(output),
		`20: a wrong key is refused with nothing written, got ${String(wrongKey)}`,
	);

	const plain = join(ctx.tmp, 'not-a-database');
	const badName = 'bad.2026-01-03T00-00-00.backup.db.enc';
	writeFileSync(plain, 'not a database '.repeat(100));
	await encryptBackupFile(plain, join(ctx.backupDir, badName));
	const corrupt = await refusal(badName, output);
	rmSync(join(ctx.backupDir, badName));
	ctx.assert(
		corrupt?.includes('integrity check') === true && !existsSync(output),
		`20: a backup that is no database is refused with nothing written, got ${String(corrupt)}`,
	);

	writeFileSync(`${output}-wal`, 'left over');
	const sidecar = await refusal(archive, output);
	rmSync(`${output}-wal`);
	ctx.assert(
		sidecar?.includes('-wal already exists') === true && !existsSync(output),
		`20: a leftover -wal is refused, got ${String(sidecar)}`,
	);
	ctx.assert(ctx.stagedLeft().length === 0, '20: staging is empty after every refusal');
}

/**
 * Both export cases, on an archive the earlier cases published.
 *
 * @param ctx - The test's directories and assertions
 * @param archive - The archive's name in the backup directory
 */
export async function exportCases(ctx: RecoveryContext, archive: string): Promise<void> {
	await exportsRows(ctx, archive);
	await refusesCleanly(ctx, archive);
}
