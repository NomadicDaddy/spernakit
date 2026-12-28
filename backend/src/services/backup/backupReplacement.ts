/**
 * Puts a finished SQLite file in place of the live database in one step.
 *
 * The new file is made ready in a folder of its own beside the live database, so on the same
 * filesystem: copied, checked, brought up to date and flushed to disk. Only then does one rename
 * replace the live file. Until that rename the live database is as it was, so an interruption at any
 * moment leaves a complete database at its path, the old one or the new one.
 *
 * @module backupReplacement
 */

import { Database } from 'bun:sqlite';
import {
	chmodSync,
	closeSync,
	copyFileSync,
	existsSync,
	fsyncSync,
	lstatSync,
	mkdirSync,
	openSync,
	realpathSync,
	renameSync,
	rmSync,
	statSync,
	unlinkSync,
} from 'node:fs';
import { basename, dirname, join } from 'node:path';

import { logger } from '../../utils/logger.ts';
import { verifyDatabaseIntegrity } from './backupIntegrityService.ts';

/** The folder beside the live database that holds the next one until it is ready. */
const REPLACEMENT_DIRNAME = '.restoring';
/** How long publishing waits for another program, such as a virus scanner, to let go of a file. */
const PUBLISH_TRIES = 20;
const PUBLISH_PAUSE_MS = 250;

const DATABASE_HELD = 'DATABASE_HELD';

interface Replacement {
	/** Remove the folder and whatever is left in it. Safe to call more than once. */
	discard: () => void;
	/**
	 * Rename the file over the live database. Every connection of this process must be closed. When it
	 * throws, the live database is as it was.
	 */
	publish: () => Promise<void>;
}

function hasWalContent(dbPath: string): boolean {
	const walPath = `${dbPath}-wal`;
	return existsSync(walPath) && statSync(walPath).size > 0;
}

/**
 * Write what still stands only in a database's write-ahead log into its main file. The last
 * connection normally does that when it closes; it can't while something else has the file open.
 *
 * @param dbPath - A database that this process has closed
 * @throws Error when the log can't be emptied, so its sidecar files must not be removed
 */
function settleWriteAheadLog(dbPath: string): void {
	if (!hasWalContent(dbPath)) return;
	const db = new Database(dbPath);
	try {
		db.run('PRAGMA wal_checkpoint(TRUNCATE)');
	} finally {
		db.close(true);
	}
	if (hasWalContent(dbPath)) {
		throw Object.assign(new Error(`Another program still has ${basename(dbPath)} open`), {
			code: DATABASE_HELD,
		});
	}
}

/**
 * Remove the WAL and SHM files of a database, so the file that takes its place isn't read together
 * with the log of the one before it.
 *
 * @param dbPath - The database file
 */
function removeSidecarFiles(dbPath: string): void {
	for (const suffix of ['-wal', '-shm']) {
		const sidecarPath = `${dbPath}${suffix}`;
		if (!existsSync(sidecarPath)) continue;
		unlinkSync(sidecarPath);
		logger.info({ path: sidecarPath }, 'Removed stale database sidecar file');
	}
}

function flush(path: string, flags: 'r' | 'r+'): void {
	const fd = openSync(path, flags);
	try {
		fsyncSync(fd);
	} finally {
		closeSync(fd);
	}
}

/**
 * Ask the system to write a finished rename to disk. It never throws: the new file is in place by
 * now, and a caller that took an error for "nothing was replaced" would be wrong. Windows has no
 * such call for a folder.
 *
 * @param path - The folder that holds the renamed file
 */
function flushFolder(path: string): void {
	if (process.platform === 'win32') return;
	try {
		flush(path, 'r');
	} catch (err) {
		logger.warn({ err, path }, 'Could not flush the database folder after a restore');
	}
}

function removeFolder(folder: string): void {
	if (!existsSync(folder)) return;
	// A link is removed as itself, never followed.
	rmSync(folder, { force: true, recursive: lstatSync(folder).isDirectory() });
}

/**
 * The live database file itself. A rename over a link would replace the link, and leave the data
 * where the link pointed.
 *
 * @param dbPath - The configured path
 * @returns The path without links
 */
function realDatabasePath(dbPath: string): string {
	return existsSync(dbPath) ? realpathSync(dbPath) : dbPath;
}

/**
 * Remove a folder of a restore. It never throws: at a start the app has to come up all the same, and
 * after a restore it must not replace the outcome.
 *
 * @param folder - The folder that held the new database
 */
function discardFolder(folder: string): void {
	try {
		removeFolder(folder);
	} catch (err) {
		logger.error(
			{ err, folder },
			'Could not remove the folder of a restore; the next start or restore removes it',
		);
	}
}

/**
 * Remove what a restore that was cut off left beside the database: a whole readable copy.
 *
 * @param dbPath - The configured database path
 */
function removeLeftoverReplacement(dbPath: string): void {
	discardFolder(join(dirname(realDatabasePath(dbPath)), REPLACEMENT_DIRNAME));
}

function isHeldElsewhere(err: unknown): boolean {
	const { code } = err as NodeJS.ErrnoException;
	return code === 'EACCES' || code === 'EBUSY' || code === 'EPERM' || code === DATABASE_HELD;
}

/**
 * Rename `path` over the live database. The log of the old database is written back and removed
 * first, never after: SQLite would read an old log together with the new file, and find it sound.
 *
 * @param path - The file that is ready
 * @param livePath - The live database file, without links
 */
async function renameOverDatabase(path: string, livePath: string): Promise<void> {
	for (let left = PUBLISH_TRIES; ; left -= 1) {
		try {
			settleWriteAheadLog(livePath);
			removeSidecarFiles(livePath);
			renameSync(path, livePath);
			break;
		} catch (err) {
			if (left <= 1 || !isHeldElsewhere(err)) throw err;
			await Bun.sleep(PUBLISH_PAUSE_MS);
		}
	}
	flushFolder(dirname(livePath));
}

/**
 * Close off, check and flush a new database file, so nothing but the rename is left to do.
 *
 * @param path - The new file
 * @param livePath - The live database file, whose permissions it takes over
 * @throws Error when it is not a sound database
 */
function makeReady(path: string, livePath: string): void {
	// Whole by itself before it is checked: only this one file is renamed.
	settleWriteAheadLog(path);
	removeSidecarFiles(path);
	const integrity = verifyDatabaseIntegrity(path, 'full');
	if (!integrity.healthy) {
		logger.error({ integrityMessage: integrity.message }, 'Integrity check failed');
		throw new Error('Backup integrity check failed');
	}
	// The live file's permissions, because the rename also brings the new file's own.
	chmodSync(path, existsSync(livePath) ? statSync(livePath).mode & 0o777 : 0o600);
	flush(path, 'r+');
}

/**
 * Make a copy of `sourcePath` ready to replace the live database, without touching the live one.
 * What an interrupted restore left behind is removed first.
 *
 * @param sourcePath - A raw SQLite file; it is only read
 * @param dbPath - The live database file
 * @param update - Brings the copy up to date before it is flushed; it must close what it opens
 * @returns The replacement
 * @throws Error when the copy isn't a sound database or can't be brought up to date
 */
function prepareReplacement(
	sourcePath: string,
	dbPath: string,
	update?: (path: string) => void,
): Replacement {
	const livePath = realDatabasePath(dbPath);
	const folder = join(dirname(livePath), REPLACEMENT_DIRNAME);
	const path = join(folder, basename(livePath));
	const discard = (): void => discardFolder(folder);

	if (existsSync(livePath) && statSync(livePath).dev !== statSync(dirname(livePath)).dev) {
		throw new Error(
			`${basename(livePath)} is mounted by itself, so it can't be replaced. Mount the folder it is in`,
		);
	}
	removeFolder(folder);
	mkdirSync(folder, { mode: 0o700 });
	try {
		copyFileSync(sourcePath, path);
		update?.(path);
		makeReady(path, livePath);
	} catch (err) {
		discard();
		throw err;
	}

	return { discard, publish: () => renameOverDatabase(path, livePath) };
}

export { prepareReplacement, removeLeftoverReplacement, REPLACEMENT_DIRNAME };
export type { Replacement };
