import { readdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

const MIGRATE_LOCK_SUFFIX = '.migrate.lock';

interface MigrationLock {
	path: string;
	release: () => void;
}

/** Who took a lock, as the lock file names them. */
interface MigrationLockHolder {
	pid: number;
	since: Date;
}

/**
 * Read the process and the time from the text of a lock file.
 *
 * @param text - The lock file's content
 * @returns The holder, or null when the text isn't one that acquireMigrationLock writes
 */
function parseMigrationLock(text: string): MigrationLockHolder | null {
	const match = /^pid (\d+) since (\S+)$/.exec(text.trim());
	if (!match?.[1] || !match[2]) return null;
	const since = new Date(match[2]);
	return Number.isNaN(since.getTime()) ? null : { pid: Number(match[1]), since };
}

/**
 * Whether it is certain that no process with the holder's number runs here. This process's own
 * number counts as gone: containers give the same number out again after a restart.
 *
 * @param holder - The lock's recorded holder
 * @returns True only when the holder is known not to run; false when it runs or can't be told
 */
function isHolderGone(holder: MigrationLockHolder): boolean {
	if (holder.pid === process.pid) return true;
	try {
		process.kill(holder.pid, 0);
		return false;
	} catch (err) {
		return (err as NodeJS.ErrnoException).code === 'ESRCH';
	}
}

/**
 * Name the finished pre-migration backups beside a database: the one of the startup runner and the
 * dated ones of `bun run db:migrate`.
 *
 * @param dbPath - The database file
 * @returns A sentence that lists them, or says that there is none
 */
function describeBackups(dbPath: string): string {
	const prefix = `${basename(dbPath)}.pre-migrate`;
	let names: string[];
	try {
		names = readdirSync(dirname(dbPath));
	} catch {
		return 'The folder of the database could not be searched for backups.';
	}
	const found = names.filter((name) => name.startsWith(prefix) && name.endsWith('.bak'));
	if (found.length === 0) return 'There is no pre-migration backup beside the database.';
	const paths = found.sort().map((name) => join(dirname(dbPath), name));
	return `Pre-migration backups beside the database: ${paths.join(', ')}.`;
}

/**
 * Say why a start is refused while a lock is there, with only what is known about it.
 *
 * @param dbPath - The database file
 * @param path - The lock file
 * @param held - The lock's content, or null when it can't be read
 * @returns The message
 */
function describeRefusal(dbPath: string, path: string, held: null | string): string {
	const holder = held === null ? null : parseMigrationLock(held);
	if (holder && isHolderGone(holder)) {
		return (
			`A lock from an earlier start is still there: ${path}, taken by process ${String(holder.pid)} ` +
			`at ${holder.since.toISOString()}. No other process with that number runs here now. Startup ` +
			`refused. ${describeBackups(dbPath)} Before you delete the lock by hand, check the ` +
			`database's integrity and what the earlier start left beside it.`
		);
	}
	return (
		`Another startup is migrating ${dbPath} (lock ${path}, held by ${held ?? 'an unreadable holder'}). ` +
		`Startup refused; retry when it finishes, or delete the lock once no process holds it.`
	);
}

/**
 * Take the startup-migration lock for one SQLite database: `<db>.migrate.lock`, created
 * exclusively in one write that records the holder. Held from before pending migrations are
 * selected until validation, any restore and backup cleanup finish, so two overlapping startups
 * can never select the same migrations, replace each other's pre-migration backup, or restore from
 * or delete the other's. A lock that is already present (another startup, or one that stopped
 * hard) refuses startup by name; it is never taken over, because a lock left by a run that died
 * mid-migration needs a person to look at the database first.
 *
 * @param dbPath - The database file being migrated
 * @returns The held lock, whose release removes it only while it is still this run's
 * @throws Error naming the lock and its recorded holder when it is already present
 */
function acquireMigrationLock(dbPath: string): MigrationLock {
	const path = dbPath + MIGRATE_LOCK_SUFFIX;
	const holder = `pid ${String(process.pid)} since ${new Date().toISOString()}`;
	try {
		writeFileSync(path, holder, { flag: 'wx' });
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
		let held: null | string = null;
		try {
			held = readFileSync(path, 'utf8');
		} catch {
			// The refusal below still names the lock.
		}
		throw new Error(describeRefusal(dbPath, path, held), { cause: err });
	}
	return {
		path,
		release: () => {
			try {
				if (readFileSync(path, 'utf8') === holder) unlinkSync(path);
			} catch {
				// Already gone; nothing to release.
			}
		},
	};
}

export { acquireMigrationLock, MIGRATE_LOCK_SUFFIX, parseMigrationLock };
