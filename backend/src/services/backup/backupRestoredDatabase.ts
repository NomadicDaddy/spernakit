import { Database } from 'bun:sqlite';
import { drizzle } from 'drizzle-orm/bun-sqlite';
import { resolve } from 'node:path';

import { projectRoot } from '../../config/configUtils.ts';
import { runAutoMigrations } from '../../db/autoMigrate.ts';
import { getDb } from '../../db/index.ts';
import * as schema from '../../db/schema/index.ts';
import { refreshSessions } from '../../db/schema/refreshSessions.ts';
import { users } from '../../db/schema/users.ts';
import { endAccessTokensUntilNow } from '../../utils/auth/signInCutoff.ts';
import { logger } from '../../utils/logger.ts';
import { closeAllConnections } from '../websocketService.ts';
import { prepareReplacement, type Replacement } from './backupReplacement.ts';

/**
 * End every sign-in: the refresh sessions, and every access token that is out. The list of ended
 * tokens stands in the database, so a restore brings back an old one; without this, an account that
 * was switched off or made after the backup could go on with the token it still had.
 *
 * @param db - The restored database
 */
function signEveryoneOut(db: ReturnType<typeof getDb>): void {
	db.transaction((tx) => {
		tx.update(users).set({ csrfToken: null, updatedAt: new Date() }).run();
		tx.delete(refreshSessions).run();
		endAccessTokensUntilNow(tx);
	});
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
		const sqlite = new Database(path);
		try {
			signEveryoneOut(drizzle(sqlite, { schema }));
		} finally {
			sqlite.close(true);
		}
	});
}

/**
 * Once the restored database is in use: end the sign-ins that were made in the old one while this one
 * was made ready, and close every live connection, because those ask for their token only now and then.
 */
function signOutLatecomers(): void {
	signEveryoneOut(getDb());
	closeAllConnections();
}

export { prepareRestoredDatabase, signOutLatecomers };
