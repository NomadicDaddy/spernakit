/**
 * Offline export cases for test-backup-staging: `bun run db:backup:export` is the way back when
 * there is no running app to restore through.
 * 19. An encrypted archive becomes a plain SQLite file that holds its rows, and the archive itself
 *     is unchanged. The previous key is tried when the current one doesn't fit.
 * 20. With neither key right, with an archive whose contents are not a database, or with an output
 *     (or a leftover `-wal`) already there, it refuses, writes no output and leaves staging empty.
 * 21. Exported into a folder every account can open, the new file is this account's alone: mode 0600
 *     on POSIX; on Windows a protected DACL with this SID only, in place before the first byte.
 * 22. An output path that is a link to nothing is refused, and the link's target isn't created.
 */
import { Database } from 'bun:sqlite';
import {
	existsSync,
	mkdirSync,
	readFileSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from 'node:fs';
import { join } from 'node:path';

import { getConfig } from '../../backend/src/config/configLoader.ts';
import { createWindowsPrivateFile } from '../../backend/src/config/windowsAccess.ts';
import { encryptBackupFile } from '../../backend/src/services/backup/backupEncryptionService.ts';
import { exportBackupSnapshot } from './backup-export.ts';
import { windowsAccessProblem } from './backup-staging-access-cases.ts';
import { makePermissive } from './backup-staging-probe.ts';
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

/** What lets another account read `path`, or null when only this account can. */
function accessProblem(ctx: RecoveryContext, path: string): null | string {
	if (process.platform === 'win32') return windowsAccessProblem(ctx, path);
	const mode = statSync(path).mode & 0o777;
	return mode === 0o600 ? null : `mode ${mode.toString(8)}`;
}

/** 21. A shared folder's permissions never reach the exported file. */
async function staysPrivateInSharedFolder(ctx: RecoveryContext, archive: string): Promise<void> {
	const shared = join(ctx.tmp, 'shared');
	mkdirSync(shared);
	makePermissive(shared);
	const plain = join(shared, 'control.txt');
	writeFileSync(plain, 'control');
	ctx.assert(accessProblem(ctx, plain) !== null, '21: an ordinary file there is open to others');

	const output = join(shared, 'exported.db');
	await exportBackupSnapshot(archive, output);
	const problem = accessProblem(ctx, output);
	ctx.assert(
		problem === null,
		`21: only this account can open the export, got ${String(problem)}`,
	);

	if (process.platform === 'win32') {
		const empty = join(shared, 'empty.db');
		createWindowsPrivateFile(empty);
		ctx.assert(
			statSync(empty).size === 0 && accessProblem(ctx, empty) === null,
			'21: the file is private while it is still empty',
		);
	}

	const missing = join(shared, 'no-such-folder', 'exported.db');
	ctx.assert(
		(await refusal(archive, missing)) !== null && !existsSync(missing),
		'21: an output that cannot be created is refused with nothing written',
	);
	ctx.assert(ctx.stagedLeft().length === 0, '21: staging is empty afterwards');
	rmSync(shared, { recursive: true });
}

/** 22. A dangling link at the output path is never followed. */
async function refusesDanglingLink(ctx: RecoveryContext, archive: string): Promise<void> {
	const target = join(ctx.tmp, 'link-target.db');
	const link = join(ctx.tmp, 'link.db');
	try {
		symlinkSync(target, link, 'file');
	} catch (err) {
		// Windows lets an ordinary account make a link only in Developer Mode.
		if ((err as NodeJS.ErrnoException).code !== 'EPERM') throw err;
		console.log('[SKIP] 22: this account may not create a symbolic link');
		return;
	}
	const refused = await refusal(archive, link);
	ctx.assert(
		refused !== null && !existsSync(target),
		`22: a link to nothing is refused and its target not created, got ${String(refused)}`,
	);
	rmSync(link, { force: true });
}

/**
 * The export cases, on an archive the earlier cases published.
 *
 * @param ctx - The test's directories and assertions
 * @param archive - The archive's name in the backup directory
 */
export async function exportCases(ctx: RecoveryContext, archive: string): Promise<void> {
	await exportsRows(ctx, archive);
	await refusesCleanly(ctx, archive);
	await staysPrivateInSharedFolder(ctx, archive);
	await refusesDanglingLink(ctx, archive);
}
