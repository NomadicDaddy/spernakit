import { Database } from 'bun:sqlite';
import { drizzle } from 'drizzle-orm/bun-sqlite';
import { resolve } from 'node:path';

import { projectRoot } from '../../config/configUtils.ts';
import { runAutoMigrations } from '../../db/autoMigrate.ts';
import { refreshSessions } from '../../db/schema/refreshSessions.ts';
import { users } from '../../db/schema/users.ts';
import { logger } from '../../utils/logger.ts';
import { prepareReplacement, type Replacement } from './backupReplacement.ts';

/**
 * End every sign-in in a database that isn't in use yet, so a restored one never starts with the
 * sign-ins it had on the day of the backup. An access token that is out already works until it
 * expires, a few minutes later.
 *
 * @param path - The database file
 */
function signEveryoneOut(path: string): void {
	const sqlite = new Database(path);
	try {
		const db = drizzle(sqlite);
		db.update(users).set({ csrfToken: null, updatedAt: new Date() }).run();
		db.delete(refreshSessions).run();
	} finally {
		sqlite.close(true);
	}
	logger.info('Signed everybody out in the restored database');
}

/**
 * Make the backup's database ready beside the live one, with every pending migration applied and
 * everybody signed out, so an older backup never runs on its old schema, and one that can't be
 * updated never gets in place.
 *
 * @param rawPath - The raw SQLite file of the backup; it is only read
 * @param dbPath - The live database file
 * @returns The replacement
 * @throws Error when it cannot be brought up to date, or is not a sound database
 */
function prepareRestoredDatabase(rawPath: string, dbPath: string): Replacement {
	return prepareReplacement(rawPath, dbPath, (path) => {
		runAutoMigrations(path, resolve(projectRoot, 'backend', 'drizzle'));
		signEveryoneOut(path);
	});
}

export { prepareRestoredDatabase };
