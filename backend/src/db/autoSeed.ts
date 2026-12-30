import type { AppConfig } from '../config/configSchema.ts';

import { getSeedUsersWithPasswords } from '../utils/auth/passwordGenerator.ts';
import { logger } from '../utils/logger.ts';
import { getDb } from './index.ts';
import { users } from './schema/users.ts';
import { createFirstAccounts } from './seed/firstAccounts.ts';
import { resetDevSeedPasswords } from './seed/index.ts';

/**
 * Auto-seed on startup when the users table is empty (SQLite only).
 *
 * This handles fresh installs where auto-migrations created the schema
 * but no seed data exists yet. Skips silently if users already exist. Throws when a production
 * seed can't hand its passwords over, and then the app doesn't start.
 *
 * PostgreSQL note: This module uses synchronous Drizzle methods (.all(), .get(), .run())
 * which are only available with the SQLite dialect. PostgreSQL deployments must
 * run seeding manually via `bun run db:seed` adapted for async queries.
 */
function runAutoSeed(config: AppConfig): void {
	const db = getDb();

	const existingUsers = db.select().from(users).limit(1).all();
	if (existingUsers.length > 0) {
		return;
	}

	logger.info('No users found - auto-seeding database...');

	const createdUsers = createFirstAccounts(db, config);
	if (createdUsers) logger.info(`Auto-seed complete: ${createdUsers.length} users created`);
}

/**
 * Dev-only safety net: re-hash seed-user passwords to their documented dev
 * values on every startup when NODE_ENV=development.
 *
 * seedUsersIfEmpty() only runs on an empty users table, so once an admin's
 * password hash drifts (manual edits, stale DB, failed-login state, etc.)
 * the documented admin/admin123 login can fail silently. This resets the
 * hashes in-place without altering roles, emails, workspace membership, or
 * requiresPasswordChange policy. No-op in production.
 */
function resetDevPasswordsIfDev(config: AppConfig): void {
	if (config.server.nodeEnv !== 'development') {
		return;
	}

	const db = getDb();
	const seedUserList = getSeedUsersWithPasswords(false);

	db.transaction((tx) => {
		resetDevSeedPasswords(tx, seedUserList, config.security.bcryptRounds);
	});
}

export { resetDevPasswordsIfDev, runAutoSeed };
