import { Database } from 'bun:sqlite';
import { drizzle } from 'drizzle-orm/bun-sqlite';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';

import type { getDb } from '../../db/index.ts';

import { getConfig } from '../../config/configLoader.ts';
import { projectRoot } from '../../config/configUtils.ts';
import { DEFAULT_REFRESH_TTL_MS, parseDurationMs } from '../../constants/auth.ts';
import { runAutoMigrations } from '../../db/autoMigrate.ts';
import * as schema from '../../db/schema/index.ts';
import { refreshSessions } from '../../db/schema/refreshSessions.ts';
import { tokenBlacklist } from '../../db/schema/tokenBlacklist.ts';
import { users } from '../../db/schema/users.ts';
import { hashToken } from '../../utils/auth/tokenBlacklist.ts';
import { logger } from '../../utils/logger.ts';
import { prepareReplacement, type Replacement } from './backupReplacement.ts';

/**
 * End every sign-in: the refresh sessions, and every access token that is out. The list of ended
 * tokens stands in the database, so a restore brings back an old one; without this, an account that
 * was switched off just before a restore could go on with the token it still had.
 *
 * @param db - The restored database
 */
function signEveryoneOut(db: ReturnType<typeof getDb>): void {
	const createdAt = new Date();
	const expiresAt = new Date(
		createdAt.getTime() +
			parseDurationMs(getConfig().security.jwtRefreshExpiresIn, DEFAULT_REFRESH_TTL_MS),
	);
	db.transaction((tx) => {
		tx.update(users).set({ csrfToken: null, updatedAt: createdAt }).run();
		tx.delete(refreshSessions).run();
		for (const { id } of tx.select({ id: users.id }).from(users).all()) {
			const tokenHash = hashToken(`restore:${String(id)}:${randomUUID()}`);
			tx.insert(tokenBlacklist)
				.values({ createdAt, expiresAt, revokesAll: true, tokenHash, userId: id })
				.run();
		}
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

export { prepareRestoredDatabase, signEveryoneOut };
