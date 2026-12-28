/**
 * Archive name cases for test-backup-staging: a new backup never replaces an earlier one.
 * 23. Two backups taken in the same second (the clock is held still) both succeed under their own
 *     names, both are listed, and each holds the rows the database had when it was taken.
 * 24. Publishing under a name that is already there is refused, and the existing file is unchanged.
 */
import { Database } from 'bun:sqlite';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';

import { createBackup } from '../../backend/src/services/backup/backupCore.ts';
import { listBackups } from '../../backend/src/services/backup/backupLifecycleService.ts';
import { openStagingArea } from '../../backend/src/services/backup/backupStaging.ts';
import { exportBackupSnapshot } from './backup-export.ts';
import { type RecoveryContext } from './backup-staging-recovery-cases.ts';

const ADDED_BETWEEN = 'between-backups';

/** Whether an archive, read through the offline export, holds the user added between the backups. */
async function holdsAddedUser(ctx: RecoveryContext, archive: string): Promise<boolean> {
	const output = join(ctx.tmp, 'archived.db');
	await exportBackupSnapshot(archive, output);
	const db = new Database(output, { readonly: true });
	try {
		return db.query('SELECT 1 FROM users WHERE username = ?').get(ADDED_BETWEEN) !== null;
	} finally {
		db.close();
		rmSync(output);
	}
}

/** 23. The second backup of a second gets a name of its own. */
async function sameSecond(ctx: RecoveryContext): Promise<void> {
	const realNow = Date.now;
	const heldAt = realNow();
	Date.now = () => heldAt;
	try {
		const first = await createBackup();
		ctx.addUser(ADDED_BETWEEN);
		const second = await createBackup();
		const firstName = basename(first.backupPath ?? '');
		const secondName = basename(second.backupPath ?? '');
		ctx.assert(
			first.success && second.success && firstName !== secondName,
			`23: both succeed under different names, got ${firstName} and ${secondName}`,
		);
		// An emergency backup of an earlier case, made in this very second, may stand between them.
		const listed = listBackups()
			.map((backup) => backup.filename)
			.filter((name) => name === firstName || name === secondName);
		ctx.assert(
			listed.join(',') === `${secondName},${firstName}`,
			`23: both are listed, the later one first, got ${listed.join(',')}`,
		);
		ctx.assert(
			!(await holdsAddedUser(ctx, firstName)),
			'23: the first archive still holds the first snapshot',
		);
		ctx.assert(
			await holdsAddedUser(ctx, secondName),
			'23: the second archive holds the second snapshot',
		);
	} finally {
		Date.now = realNow;
	}
}

/** 24. Publication keeps whatever already has the name. */
function publishKeepsExisting(ctx: RecoveryContext): void {
	const name = 'taken.2026-01-04T00-00-00.backup.db.enc';
	const existing = join(ctx.backupDir, name);
	writeFileSync(existing, 'the earlier backup');
	const staging = openStagingArea();
	try {
		const staged = staging.path(name);
		writeFileSync(staged, 'the later backup');
		let refused = '';
		try {
			staging.publish(staged, name);
		} catch (err) {
			refused = err instanceof Error ? err.message : String(err);
		}
		ctx.assert(
			refused.includes('already exists') &&
				readFileSync(existing, 'utf8') === 'the earlier backup',
			`24: a taken name is refused and the file kept, got ${refused || 'no error'}`,
		);
	} finally {
		staging.dispose();
		rmSync(existing);
	}
}

/**
 * Both name cases.
 *
 * @param ctx - The test's directories, database and assertions
 */
export async function nameCases(ctx: RecoveryContext): Promise<void> {
	await sameSecond(ctx);
	publishKeepsExisting(ctx);
}
