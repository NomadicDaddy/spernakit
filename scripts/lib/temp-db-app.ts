/**
 * The throwaway database every in-process regression gate starts its application on.
 *
 * Each gate used to build this by hand: a temp directory, the migrations applied to a SQLite file
 * inside it, that file opened as the application's database, and on the way out the database closed
 * and the directory removed. That part never varied, so it lives here.
 *
 * What does vary stays with each gate: how it mutates the loaded config, which users it seeds and
 * in what order, and what it builds on top. So this takes no options; a gate calls it between its
 * own config setup and its own seeding.
 *
 * Removal is checked, not assumed. On Windows a database file still held open cannot be deleted,
 * and until 3.53.2 one always was: the migration runner's unfinalized VACUUM INTO statement kept
 * its closed connection alive, so every gate left its directory behind and the silent catch here
 * hid it. dispose now removes only the directory this call created and counts it gone only when a
 * no-follow check says it does not exist (ENOENT). A leftover, or a check that cannot tell, is
 * reported as a [WARN] naming the path and the error code. Neither fails the gate: cleanup is not
 * what the gate is testing.
 *
 * A gate that throws or exits before its dispose cleans up as well: the directory is removed when
 * the process ends (removeAtExit), so no gate needs a finally for it. A killed process runs no such
 * handler.
 */
import { lstatSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { UserRole } from '../../backend/src/types/roles.ts';

import { runAutoMigrations } from '../../backend/src/db/autoMigrate.ts';
import { closeDatabase, getDb, initializeDatabase } from '../../backend/src/db/index.ts';
import { users } from '../../backend/src/db/schema/users.ts';
import { getSeedUsersWithPasswords } from '../../backend/src/utils/auth/passwordGenerator.ts';

/** An open, migrated temp-file database, and the way to close and remove it. */
interface TempDatabase {
	dbPath: string;
	/** The directory this call created; dispose removes this path and nothing else. */
	dir: string;
	dispose: () => Promise<void>;
}

/** The no-follow check removal is confirmed with; replaceable only so a test can make it fail. */
type PathCheck = (path: string) => unknown;

function errorCode(err: unknown): string {
	return (err as NodeJS.ErrnoException | undefined)?.code ?? 'UNKNOWN';
}

/**
 * Remove a directory this module created. It counts as gone only when the no-follow check throws
 * ENOENT. Otherwise warn with the exact path: "left behind" with the removal's error code when the
 * directory is still there, or "could not be confirmed" with the check's code when the check failed
 * any other way. Never throws.
 *
 * @param dir - The exact directory startTempDatabase created.
 * @param check - The existence check; lstatSync, which does not follow links.
 */
function removeCreatedDirectory(dir: string, check: PathCheck = lstatSync): void {
	let removeCode = 'UNKNOWN';
	try {
		rmSync(dir, { force: true, recursive: true });
	} catch (err) {
		removeCode = errorCode(err);
	}
	try {
		check(dir);
	} catch (err) {
		const code = errorCode(err);
		if (code === 'ENOENT') return;
		console.warn(
			`[WARN] temp database directory removal could not be confirmed: ${dir} (${code})`,
		);
		return;
	}
	console.warn(`[WARN] temp database directory left behind: ${dir} (${removeCode})`);
}

/** Leave the directory for the first of these that can be entered. Never throws. */
function leaveFor(places: string[]): void {
	for (const place of places) {
		try {
			process.chdir(place);
			return;
		} catch {
			// Gone by now: try the next. With none left the process stays where it is.
		}
	}
}

/**
 * Close the application's database and remove a directory when the process ends, however it ends by
 * itself. An error in here never replaces the gate's own error or exit code.
 *
 * @param dir - The directory the caller has just created.
 * @param cwd - The working directory to go back to first, since Windows can't remove the current one.
 * @returns Call it once the directory has been disposed of, so that it isn't touched again.
 */
function removeAtExit(dir: string, cwd = process.cwd()): () => void {
	const onExit = (): void => {
		// For SQLite this closes before it returns, which is what an exit handler needs.
		closeDatabase().catch(() => undefined);
		leaveFor([cwd, tmpdir()]);
		removeCreatedDirectory(dir);
	};
	process.once('exit', onExit);
	return () => {
		process.off('exit', onExit);
	};
}

/**
 * Migrate a SQLite file in a fresh temp directory and open it as the application's database.
 *
 * @param repoRoot - Absolute path to the repository root, which is where the migrations are.
 * @param prefix - The temp directory's name prefix, so a leftover one says which gate made it.
 * @returns The database file's path, the directory created for it, and a `dispose` that closes the
 *   database, then removes that directory and warns if it could not.
 */
function startTempDatabase(repoRoot: string, prefix: string): TempDatabase {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	const disposed = removeAtExit(dir);
	const dbPath = join(dir, 'test.db');
	runAutoMigrations(dbPath, join(repoRoot, 'backend', 'drizzle'));
	initializeDatabase(dbPath);
	return {
		dbPath,
		dir,
		dispose: async () => {
			await closeDatabase();
			removeCreatedDirectory(dir);
			disposed();
		},
	};
}

/** The id of a seeded account, looked up by the role the seed gave it. */
function seedUserId(role: UserRole): number {
	const seed = getSeedUsersWithPasswords(false).find((user) => user.role === role);
	if (!seed) throw new Error(`SEED_USERS carries no ${role} account`);
	const row = getDb()
		.select()
		.from(users)
		.all()
		.find((user) => user.username === seed.username);
	if (!row) throw new Error(`the seed produced no ${seed.username} account`);
	return row.id;
}

export type { TempDatabase };
export { removeAtExit, removeCreatedDirectory, seedUserId, startTempDatabase };
