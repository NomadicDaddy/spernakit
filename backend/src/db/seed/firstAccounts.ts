import { rmSync } from 'node:fs';

import type { AppConfig } from '../../config/configSchema.ts';
import type { CreatedUser, SeedDb } from './types.ts';

import {
	getSeedUsersWithPasswords,
	resolveCrawlEmail,
} from '../../utils/auth/passwordGenerator.ts';
import { logDatabase } from '../../utils/logger.ts';
import { writeFirstSignInsFile } from '../firstSignInsFile.ts';
import { printSeedCredentialsToConsole } from '../seedCredentialDisplay.ts';
import { executeSeedOrchestration } from './orchestration.ts';

/**
 * Create the first accounts of an empty database and hand their passwords over. The app's start
 * (autoSeed.ts) and `db:seed` (seed.ts) both come here, after they found no user.
 *
 * In production the passwords are generated and go once into a private file, which is written
 * before the accounts, so an account never exists whose password nobody can read. When the accounts
 * can't be created, the file goes again. In development they are the known ones, shown on a console.
 *
 * @param db - Drizzle database handle
 * @param config - The app's config
 * @returns The created users, or null if there were users already
 * @throws Error saying what to do when a production seed can't hand its passwords over
 */
function createFirstAccounts(db: SeedDb, config: AppConfig): CreatedUser[] | null {
	const isProduction = config.server.nodeEnv === 'production';
	const seedUsers = getSeedUsersWithPasswords(isProduction);
	const file = isProduction
		? writeFirstSignInsFile(config.security.firstSignInsFolder, config.app.slug, seedUsers)
		: null;

	let created: CreatedUser[] | null = null;
	try {
		created = executeSeedOrchestration(db, {
			bcryptRounds: config.security.bcryptRounds,
			crawlEmail: resolveCrawlEmail(config.testing.crawlLoginEmail, isProduction),
			isProduction,
			seedUsers,
		});
	} finally {
		if (file && !created) rmSync(file, { force: true });
	}
	if (!created) return null;

	if (file) {
		logDatabase(
			'warn',
			`The first sign-ins are in ${file}. Every account must choose a new password at its first sign-in. Delete the file after that.`,
		);
	} else {
		printSeedCredentialsToConsole(seedUsers);
	}
	return created;
}

export { createFirstAccounts };
