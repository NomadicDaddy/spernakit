import { readFileSync, unlinkSync, writeFileSync } from 'node:fs';

const MIGRATE_LOCK_SUFFIX = '.migrate.lock';

interface MigrationLock {
	path: string;
	release: () => void;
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
		let held = 'an unreadable holder';
		try {
			held = readFileSync(path, 'utf8');
		} catch {
			// The refusal below still names the lock.
		}
		throw new Error(
			`Another startup is migrating ${dbPath} (lock ${path}, held by ${held}). Startup refused; ` +
				`retry when it finishes, or delete the lock once no process holds it.`,
			{ cause: err },
		);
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

export { acquireMigrationLock, MIGRATE_LOCK_SUFFIX };
