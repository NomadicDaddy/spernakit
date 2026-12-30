import { eq } from 'drizzle-orm';

import type { CreatedUser, SeedDb, SeedUser } from './types.ts';

import { normalizeEmail } from '../../utils/validation.ts';
import { users } from '../schema/users.ts';
import { workspaceRoleMap } from './constants.ts';
import { addUsersToDefaultWorkspace, createDefaultWorkspace, seedUsersIfEmpty } from './index.ts';

interface SeedOrchestrationConfig {
	bcryptRounds: number;
	crawlEmail: string | undefined;
	isProduction: boolean;
	seedUsers: SeedUser[];
}

/**
 * Create the first accounts, their workspace and their memberships, all of them or nothing.
 *
 * Within one transaction, in which nothing may await, because SQLite commits at the first await:
 * 1. Seeds users if the users table is empty
 * 2. Clears requiresPasswordChange for the crawl user (if there is one; never in production)
 * 3. Creates the default workspace with sysop as owner
 * 4. Adds all created users to the default workspace with role mapping
 *
 * @returns Array of created users, or null if users already existed
 */
function executeSeedOrchestration(
	db: SeedDb,
	config: SeedOrchestrationConfig,
): CreatedUser[] | null {
	return db.transaction((tx) => {
		const created = seedUsersIfEmpty(
			tx,
			config.seedUsers,
			config.bcryptRounds,
			config.isProduction,
		);
		if (!created) {
			return null;
		}

		// Clear requiresPasswordChange for crawl user so automated tests work
		if (config.crawlEmail) {
			tx.update(users)
				.set({ requiresPasswordChange: false })
				.where(eq(users.email, normalizeEmail(config.crawlEmail)))
				.run();
		}

		const sysopUser = created.find((u) => u.username === 'sysop');
		if (!sysopUser) {
			throw new Error('sysop user not found after creation');
		}

		const workspace = createDefaultWorkspace(tx, sysopUser.id);
		addUsersToDefaultWorkspace(tx, created, workspace.id, workspaceRoleMap);

		return created;
	});
}

export { executeSeedOrchestration };
export type { SeedOrchestrationConfig };
