/**
 * Where a restore can be cut off, and what the next start finds, for test-backup-staging.
 *
 * | 34. The app dies                                            | The next start finds       |
 * | ----------------------------------------------------------- | -------------------------- |
 * | while the new database is being made ready                  | the old one, with all rows |
 * | after that, with the old one still open and rows in its WAL | the old one, with all rows |
 * | when the old one is closed and its log is gone              | the old one, with all rows |
 * | right after the rename                                      | the new one, signed out    |
 * | in a rollback, before its rename                            | the restored one           |
 *
 * Each row is a copy of the files as they stand at that moment, opened the way a start opens them. A
 * start also removes the folder that the restore left.
 * 35. A database path that is a link stays one, and the file it points at is replaced. Not on
 *     Windows, where making a file link needs a right that most accounts don't have.
 */
import { Database } from 'bun:sqlite';
import {
	cpSync,
	existsSync,
	lstatSync,
	mkdirSync,
	readdirSync,
	rmSync,
	symlinkSync,
} from 'node:fs';
import { join, resolve } from 'node:path';

import type { RecoveryContext } from './backup-staging-recovery-cases.ts';

import { runAutoMigrations } from '../../backend/src/db/autoMigrate.ts';
import { verifyDatabaseIntegrity } from '../../backend/src/services/backup/backupIntegrityService.ts';
import {
	prepareReplacement,
	removeLeftoverReplacement,
	type Replacement,
} from '../../backend/src/services/backup/backupReplacement.ts';
import { prepareRestoredDatabase } from '../../backend/src/services/backup/backupRestoredDatabase.ts';

const MIGRATIONS = resolve('backend', 'drizzle');
const NAME = 'app.db';

/** Add an account that is signed in. */
function signIn(db: Database, name: string): void {
	db.run(
		"INSERT INTO users (email, username, password_hash, role, csrf_token, created_at, updated_at) VALUES (?, ?, 'x', 'VIEWER', ?, 1, 1)",
		[`${name}@example.com`, name, `signed-in-${name}`],
	);
}

function newDatabase(path: string, name: string): void {
	runAutoMigrations(path, MIGRATIONS);
	const db = new Database(path);
	signIn(db, name);
	db.close(true);
}

/** Open a copy of `folder` as a start does, and say who is in it and who is still signed in. */
function nextStart(ctx: RecoveryContext, folder: string): string {
	const copy = join(ctx.tmp, 'next-start');
	rmSync(copy, { force: true, recursive: true });
	cpSync(folder, copy, { recursive: true });
	const path = join(copy, NAME);
	removeLeftoverReplacement(path);
	runAutoMigrations(path, MIGRATIONS);
	const db = new Database(path);
	try {
		const rows = db
			.query<{ isOut: number; name: string }, []>(
				'SELECT username AS name, csrf_token IS NULL AND EXISTS (SELECT 1 FROM token_blacklist b WHERE b.user_id = users.id AND b.revokes_all) AS isOut FROM users ORDER BY id',
			)
			.all();
		const { healthy } = verifyDatabaseIntegrity(path, 'full');
		const left = readdirSync(copy).filter((name) => !name.startsWith(NAME));
		return [
			healthy ? 'sound' : 'damaged',
			...rows.map(({ isOut, name }) => (isOut === 1 ? name : `${name} (signed in)`)),
			...left,
		].join(', ');
	} finally {
		db.close(true);
	}
}

/** 34. The table above, row by row. */
async function cutOffAnywhere(ctx: RecoveryContext): Promise<void> {
	const folder = join(ctx.tmp, 'cut-off');
	mkdirSync(folder);
	const live = join(folder, NAME);
	const backup = join(ctx.tmp, 'cut-off-backup.db');
	newDatabase(live, 'old');
	newDatabase(backup, 'restored');
	const finds = (when: string, expected: string): void => {
		const found = nextStart(ctx, folder);
		ctx.assert(found === expected, `34: ${when}: expected ${expected}, found ${found}`);
	};
	const OLD = 'sound, old (signed in), newest (signed in)';

	const open = new Database(live);
	let replacement: Replacement;
	try {
		open.run('PRAGMA journal_mode = WAL');
		open.run('PRAGMA wal_autocheckpoint = 0');
		signIn(open, 'newest');
		prepareReplacement(backup, live, () => finds('while the new one is made ready', OLD));
		replacement = prepareRestoredDatabase(backup, live);
		ctx.assert(existsSync(`${live}-wal`), '34: control: the newest row stands in the WAL');
		finds('ready, with the old one open', OLD);
	} finally {
		open.close(true);
	}
	ctx.assert(!existsSync(`${live}-wal`), '34: control: the log of the old one is gone');
	finds('with the old one closed', OLD);
	await replacement.publish();
	finds('right after the rename', 'sound, restored');

	const rollback = join(ctx.tmp, 'cut-off-rollback.db');
	newDatabase(rollback, 'before');
	const back = prepareReplacement(rollback, live);
	finds('in a rollback, before its rename', 'sound, restored');
	await back.publish();
	back.discard();
	finds('after a rollback', 'sound, before (signed in)');
}

/** 35. A linked database file. */
async function linkedDatabase(ctx: RecoveryContext): Promise<void> {
	if (process.platform === 'win32') return;
	const [volume, data] = [join(ctx.tmp, 'volume'), join(ctx.tmp, 'linked-data')];
	mkdirSync(volume);
	mkdirSync(data);
	const link = join(data, NAME);
	const backup = join(ctx.tmp, 'linked-backup.db');
	newDatabase(join(volume, NAME), 'old');
	newDatabase(backup, 'restored');
	symlinkSync(join(volume, NAME), link);
	const replacement = prepareRestoredDatabase(backup, link);
	await replacement.publish();
	replacement.discard();
	ctx.assert(lstatSync(link).isSymbolicLink(), '35: the link is still a link');
	const found = nextStart(ctx, volume);
	ctx.assert(found === 'sound, restored', `35: its target is the restored one, found ${found}`);
}

/** Both cases, in order. */
export async function interruptionCases(ctx: RecoveryContext): Promise<void> {
	await cutOffAnywhere(ctx);
	await linkedDatabase(ctx);
}
