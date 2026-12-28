/** Lets start.ts wait for a database update that the backend it launched is running. */
import { readFileSync } from 'node:fs';

import type { AppConfig } from '../app-config-types.ts';

import { resolveLocalDbPath } from '../../../backend/src/config/databaseLocation.ts';
import { MIGRATE_LOCK_SUFFIX, parseMigrationLock } from '../../../backend/src/db/migrate/lock.ts';
import { isProcessBeneath } from './process-parent.ts';

function readLock(path: string): null | string {
	try {
		return readFileSync(path, 'utf8');
	} catch {
		return null;
	}
}

/**
 * Watch the migration lock of the configured database.
 *
 * Only the lock of this start counts: one taken after the launch, by the launched process or one
 * beneath it. A lock that another start left behind must not make this one wait forever.
 * @returns A check that is true while the launched backend updates its database
 */
export function watchMigrationLock(
	rootDir: string,
	database: AppConfig['database'],
	launchedPid: number,
	launchedAt: Date,
): () => boolean {
	const { dialect = 'sqlite', url = '' } = database ?? {};
	const dbPath = dialect === 'sqlite' ? resolveLocalDbPath({ dialect, url }, rootDir) : null;
	if (dbPath === null) return () => false;

	return () => {
		const lock = readLock(dbPath + MIGRATE_LOCK_SUFFIX);
		const holder = lock === null ? null : parseMigrationLock(lock);
		return (
			holder !== null &&
			holder.since >= launchedAt &&
			isProcessBeneath(holder.pid, launchedPid)
		);
	};
}
