/**
 * How a restore puts the new database in place, for test-backup-staging.
 * 28. An older backup comes back with every migration applied, and the backup file itself is only
 *     read.
 * 29. A backup that can't be brought up to date is refused. So is a file that is no sound
 *     database. The live database file is the same, byte for byte, and the app goes on using it.
 * 30. What a restore that was cut off left beside the live database is no obstacle to the next one,
 *     which removes it. Until then the live database is complete.
 * 31. While something else holds the live database open, it isn't replaced: the restore says so,
 *     and no row is lost, also none that stands only in the WAL. Something that lets go after a
 *     moment, as a virus scanner does, only delays the restore.
 * 32. After a restore, and after its rollback, no service answers from the database that is gone.
 *     An access token from before the restore is refused, also one that was issued while the new
 *     database was made ready, and one issued afterward is not.
 * 33. A job that can't remove its staging folder leaves it to the next job of the same process, and
 *     a folder still in use stays.
 */
import { Database } from 'bun:sqlite';
import {
	chmodSync,
	cpSync,
	existsSync,
	mkdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';

import type { RecoveryContext } from './backup-staging-recovery-cases.ts';

import { runAutoMigrations } from '../../backend/src/db/autoMigrate.ts';
import { getDb } from '../../backend/src/db/index.ts';
import { users } from '../../backend/src/db/schema/users.ts';
import {
	getAuthSettings,
	updateAuthSettings,
} from '../../backend/src/services/auth/authSecurityService.ts';
import { restoreFromBackup } from '../../backend/src/services/backup/backupCore.ts';
import {
	prepareReplacement,
	REPLACEMENT_DIRNAME,
} from '../../backend/src/services/backup/backupReplacement.ts';
import { openStagingArea } from '../../backend/src/services/backup/backupStaging.ts';
import { getByKeyRaw } from '../../backend/src/services/settings/settingsQueries.ts';
import {
	getSmtpConfig,
	updateSmtpConfig,
} from '../../backend/src/services/smtp/smtpConfigService.ts';
import { getUserCache } from '../../backend/src/services/user/userCrudHelpers.ts';
import { isUserTokensRevokedAfter } from '../../backend/src/utils/auth/tokenBlacklist.ts';
import {
	getCachedPasswordChange,
	setCachedPasswordChange,
} from '../../backend/src/utils/passwordChangeCache.ts';

interface ReplacementContext extends RecoveryContext {
	dbPath: string;
}

const MIGRATIONS = resolve('backend', 'drizzle');
const UNCHANGED = 'The current database was not changed';

/** The migrations as they were before the last one, which puts every email address in lower case. */
function olderMigrations(ctx: ReplacementContext): string {
	const folder = join(ctx.tmp, 'older-migrations');
	cpSync(MIGRATIONS, folder, { recursive: true });
	const journalPath = join(folder, 'meta', '_journal.json');
	const journal = JSON.parse(readFileSync(journalPath, 'utf8')) as { entries: { tag: string }[] };
	for (;;) {
		const last = journal.entries.pop();
		if (!last) throw new Error('No migration puts email addresses in lower case anymore');
		rmSync(join(folder, `${last.tag}.sql`));
		if (last.tag.endsWith('_lowercase_user_emails')) break;
	}
	writeFileSync(journalPath, JSON.stringify(journal));
	return folder;
}

/** A plain backup file made before the last migration, with one account for each address. */
function olderBackup(ctx: ReplacementContext, name: string, addresses: string[]): string {
	const path = join(ctx.backupDir, name);
	runAutoMigrations(path, olderMigrationsOnce(ctx));
	const db = new Database(path);
	try {
		const add = db.prepare(
			"INSERT INTO users (email, username, password_hash, role, created_at, updated_at) VALUES (?, ?, 'x', 'VIEWER', 1, 1)",
		);
		for (const [index, address] of addresses.entries())
			add.run(address, `older${String(index)}`);
		add.finalize();
		db.run('PRAGMA journal_mode = DELETE');
	} finally {
		db.close(true);
	}
	return path;
}

let older: string | undefined;
function olderMigrationsOnce(ctx: ReplacementContext): string {
	older ??= olderMigrations(ctx);
	return older;
}

const leftBeside = (ctx: ReplacementContext): boolean =>
	existsSync(join(dirname(ctx.dbPath), REPLACEMENT_DIRNAME));

/** 28. An older backup is brought up to date. */
async function olderBackupIsUpdated(ctx: ReplacementContext): Promise<void> {
	const backup = olderBackup(ctx, 'older.2026-01-03T00-00-00.backup.db', ['Old@Example.com']);
	const before = readFileSync(backup);
	const restored = await restoreFromBackup(backup);
	ctx.assert(restored.success, `28: the restore succeeds, got ${String(restored.error)}`);
	ctx.assert(
		ctx.emails().join(',') === 'old@example.com',
		`28: the last migration ran on the restored rows, got ${ctx.emails().join(',')}`,
	);
	ctx.assert(readFileSync(backup).equals(before), '28: the backup file is unchanged');
	ctx.assert(!leftBeside(ctx), '28: nothing is left beside the live database');
	rmSync(backup);
}

/** 29. What can't become a sound, current database never gets in place. */
async function unfitBackupsAreRefused(ctx: ReplacementContext): Promise<void> {
	ctx.addUser('live');
	const rows = ctx.emails().join(',');
	getDb().run('PRAGMA wal_checkpoint(TRUNCATE)');
	const before = readFileSync(ctx.dbPath);
	const colliding = olderBackup(ctx, 'colliding.2026-01-04T00-00-00.backup.db', [
		'Twice@Example.com',
		'twice@example.com',
	]);
	const damaged = join(ctx.backupDir, 'damaged.2026-01-05T00-00-00.backup.db');
	const bytes = Buffer.from(before);
	bytes.fill(0xff, 4096, 4096 * 6);
	writeFileSync(damaged, bytes);
	for (const [what, path] of [
		['a backup that fails its migration', colliding],
		['a damaged backup', damaged],
	] as const) {
		const refused = await restoreFromBackup(path);
		ctx.assert(
			!refused.success && refused.error?.includes(UNCHANGED) === true,
			`29: ${what} is refused, got ${String(refused.error)}`,
		);
		ctx.assert(readFileSync(ctx.dbPath).equals(before), `29: ${what} leaves the live file`);
		ctx.assert(ctx.emails().join(',') === rows, `29: ${what} leaves the live rows`);
		ctx.assert(!leftBeside(ctx), `29: ${what} leaves nothing beside the live database`);
		rmSync(path);
	}
}

/** 30. A restore that was cut off before the rename. */
async function cutOffRestore(ctx: ReplacementContext, archive: string): Promise<void> {
	const rows = ctx.emails().join(',');
	const source = olderBackup(ctx, 'cut.2026-01-06T00-00-00.backup.db', ['cut@example.com']);
	// Never published and never discarded: what a killed process leaves.
	prepareReplacement(source, ctx.dbPath);
	ctx.assert(leftBeside(ctx), '30: control: the cut-off restore left its folder');
	ctx.assert(ctx.emails().join(',') === rows, '30: the live database is complete');
	const next = await restoreFromBackup(archive);
	ctx.assert(next.success, `30: the next restore succeeds, got ${String(next.error)}`);
	ctx.assert(!ctx.emails().includes('cut@example.com'), '30: with its own rows');
	ctx.assert(!leftBeside(ctx), '30: the leftover is gone');
	rmSync(source);
}

/** 31. Something else holds the live database open. */
async function heldDatabase(ctx: ReplacementContext, archive: string): Promise<void> {
	const other = new Database(ctx.dbPath);
	other.run('BEGIN');
	other.query('SELECT count(*) FROM users').get();
	try {
		ctx.addUser('while-held');
		const refused = await restoreFromBackup(archive);
		ctx.assert(
			!refused.success && refused.error?.includes(UNCHANGED) === true,
			`31: the restore is refused, got ${String(refused.error)}`,
		);
	} finally {
		other.close(true);
	}
	ctx.assert(ctx.emails().includes('while-held@example.com'), '31: the newest row is kept');
	const passing = new Database(ctx.dbPath);
	passing.run('BEGIN');
	passing.query('SELECT count(*) FROM users').get();
	const letGo = setTimeout(() => passing.close(true), 1000);
	const after = await restoreFromBackup(archive);
	clearTimeout(letGo);
	ctx.assert(after.success, `31: a short hold only delays it, got ${String(after.error)}`);
}

/** 32. Every service reads the database that is there now. */
async function cachesFollow(ctx: ReplacementContext, archive: string): Promise<void> {
	const days = getAuthSettings().passwordExpiryDays;
	const { host } = await getSmtpConfig();
	updateAuthSettings({ passwordExpiryDays: days + 7 }, 1);
	await updateSmtpConfig({ host: 'after.example.com' }, 1);
	setCachedPasswordChange(1, true);
	getUserCache().set(1, { id: 1 } as never);
	ctx.assert(
		getAuthSettings().passwordExpiryDays === days + 7 &&
			(await getSmtpConfig()).host === 'after.example.com' &&
			getByKeyRaw('authentication') !== null,
		'32: control: the services answer from their caches',
	);
	const restored = await restoreFromBackup(archive);
	ctx.assert(restored.success, `32: the restore succeeds, got ${String(restored.error)}`);
	ctx.assert(getAuthSettings().passwordExpiryDays === days, '32: the sign-in settings follow');
	ctx.assert((await getSmtpConfig()).host === host, '32: the email settings follow');
	ctx.assert(getCachedPasswordChange(1) === undefined, '32: the password flags are forgotten');
	ctx.assert(getUserCache().size === 0, '32: the user profiles are forgotten');
	const id = getDb().select({ id: users.id }).from(users).get()?.id ?? 0;
	const justBefore = new Date(Date.now() - 1000);
	ctx.assert(isUserTokensRevokedAfter(id, justBefore), '32: an older access token is refused');
	const later = new Date(Date.now() + 2000);
	ctx.assert(!isUserTokensRevokedAfter(id, later), '32: a new access token is accepted');
}

/**
 * Keep a staged file's folder from being removed.
 *
 * @param path - The file
 * @returns Ends that again
 */
function holdFolder(path: string): () => void {
	if (process.platform === 'win32') {
		// SQLite opens its files without letting anyone delete them meanwhile.
		const db = new Database(path);
		db.query('SELECT count(*) FROM sqlite_schema').get();
		return () => db.close(true);
	}
	chmodSync(dirname(path), 0o500);
	return () => chmodSync(dirname(path), 0o700);
}

/** 33. A staging folder that couldn't be removed. */
function failedDisposal(ctx: ReplacementContext): void {
	// Root may remove everything, so on POSIX this can't be shown as root.
	if (process.getuid?.() === 0) return;
	const active = openStagingArea();
	const finished = openStagingArea();
	writeFileSync(active.path('raw.db'), 'plaintext rows');
	writeFileSync(finished.path('raw.db'), '');
	const release = holdFolder(finished.path('raw.db'));
	try {
		finished.dispose();
	} finally {
		release();
	}
	ctx.assert(existsSync(finished.path('raw.db')), '33: control: the folder could not be removed');
	const next = openStagingArea();
	ctx.assert(!existsSync(finished.path('raw.db')), '33: the next job removes it');
	ctx.assert(existsSync(active.path('raw.db')), '33: a folder still in use stays');
	next.dispose();
	active.dispose();
	ctx.assert(ctx.stagedLeft().length === 0, '33: staging is empty afterward');
}

/** Every case about the swap itself, in order: 28 to 33. */
export async function replacementCases(ctx: ReplacementContext, archive: string): Promise<void> {
	mkdirSync(ctx.backupDir, { recursive: true });
	await olderBackupIsUpdated(ctx);
	await unfitBackupsAreRefused(ctx);
	await cutOffRestore(ctx, archive);
	await heldDatabase(ctx, archive);
	await cachesFollow(ctx, archive);
	failedDisposal(ctx);
}
