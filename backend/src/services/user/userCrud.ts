import { and, eq } from 'drizzle-orm';

import type { UserRole } from '../../types/roles.ts';

import { getDb } from '../../db/index.ts';
import { users } from '../../db/schema/users.ts';
import { endAllRefreshSessions } from '../../utils/auth/refreshSessions.ts';
import {
	isRawUniqueViolation,
	ResourceProtectedError,
	UniqueConstraintError,
} from '../../utils/errorResponse.ts';
import { normalizeEmail } from '../../utils/validation.ts';
import { cancelPendingEmailChanges } from '../auth/pendingCredentialTokens.ts';
import { hashPassword } from '../authService.ts';
import { bulkDeleteUsers, bulkUpdateUserRoles } from './userBatchService.ts';
import {
	buildUpdateUserPayload,
	countOwnedActiveWorkspaces,
	enforceUserUniqueness,
	getExistingUserForUpdate,
	getUserCache,
	ownedWorkspacesMessage,
	type UpdateInput,
	type UserPublic,
} from './userCrudHelpers.ts';
import { getUserById, listUsers, userPublicFields } from './userQueries.ts';

interface CreateInput {
	createdBy?: number;
	email: string;
	password: string;
	role: UserRole;
	username: string;
}

/**
 * Turn a raw users.username or users.email unique-index violation into the UniqueConstraintError
 * the routes answer 409 with. Anything else is rethrown unchanged. The pre-checks catch the
 * ordinary case; this covers a value claimed between the pre-check and the write.
 *
 * @param err - Error thrown by a users insert or update
 */
function rethrowUserUniqueViolation(err: unknown): never {
	if (
		isRawUniqueViolation(err, 'users.username') ||
		isRawUniqueViolation(err, 'users_username')
	) {
		throw new UniqueConstraintError('Username already taken');
	}
	if (isRawUniqueViolation(err, 'users.email') || isRawUniqueViolation(err, 'users_email')) {
		throw new UniqueConstraintError('Email already taken');
	}
	throw err;
}

/**
 * Create a new user.
 *
 * @param input - User data
 * @returns Created user (without password hash)
 */
async function createUser(input: CreateInput): Promise<UserPublic> {
	const db = getDb();
	const passwordHash = await hashPassword(input.password);

	const created = db.transaction((tx) => {
		try {
			tx.insert(users)
				.values({
					...(input.createdBy ? { createdBy: input.createdBy } : {}),
					email: normalizeEmail(input.email),
					passwordHash,
					role: input.role,
					username: input.username,
				})
				.run();
		} catch (err: unknown) {
			rethrowUserUniqueViolation(err);
		}

		const row = tx
			.select(userPublicFields)
			.from(users)
			.where(eq(users.username, input.username))
			.get();

		if (!row) {
			throw new Error(`Failed to retrieve user '${input.username}' after creation`);
		}

		return row;
	});

	return created;
}

/**
 * Update an existing user. An email that differs from the stored one only in letter case is no
 * change of address.
 *
 * @param id - User ID
 * @param changes - Fields to update
 * @returns Updated user or null if not found
 */
function updateUser(id: number, changes: UpdateInput): null | UserPublic {
	const input =
		changes.email === undefined
			? changes
			: { ...changes, email: normalizeEmail(changes.email) };
	const db = getDb();
	const userCache = getUserCache();

	const existing = getExistingUserForUpdate(id);
	if (!existing || existing.isDeleted) return null;

	enforceUserUniqueness(id, input, existing);
	const updateData = buildUpdateUserPayload(input, existing);

	let updated: undefined | UserPublic;
	try {
		updated = db.transaction((tx) => {
			if (input.email !== undefined && input.email !== existing.email) {
				cancelPendingEmailChanges(id, tx);
			}
			return tx
				.update(users)
				.set(updateData)
				.where(eq(users.id, id))
				.returning(userPublicFields)
				.all()[0];
		});
	} catch (err: unknown) {
		rethrowUserUniqueViolation(err);
	}

	userCache.delete(id);
	if (updated) {
		userCache.set(id, updated);
	}
	return updated ?? null;
}

/**
 * Soft delete a user.
 *
 * Mirrors the hard-delete `restrict` FK on workspaces.ownerId: a user who owns
 * active workspaces cannot be deleted until those workspaces are deleted. Clears
 * session credentials (refresh token hash, CSRF token) so a soft-deleted user
 * cannot keep refreshing sessions.
 *
 * @param id - User ID
 * @param deletedBy - ID of user performing the delete
 * @returns True if deleted
 * @throws ResourceProtectedError when the user owns active workspaces
 */
function softDeleteUser(id: number, deletedBy: number): boolean {
	const db = getDb();
	const userCache = getUserCache();
	const existing = db
		.select({ id: users.id })
		.from(users)
		.where(and(eq(users.id, id), eq(users.isDeleted, false)))
		.get();

	if (!existing) return false;

	const ownedCount = countOwnedActiveWorkspaces([id]).get(id) ?? 0;
	if (ownedCount > 0) throw new ResourceProtectedError(ownedWorkspacesMessage(ownedCount));

	db.update(users)
		.set({
			csrfToken: null,
			deletedAt: new Date(),
			deletedBy,
			isDeleted: true,
			lastLoginIp: null,
			updatedAt: new Date(),
		})
		.where(eq(users.id, id))
		.run();
	endAllRefreshSessions(id);

	userCache.delete(id);
	return true;
}

export {
	bulkDeleteUsers,
	bulkUpdateUserRoles,
	createUser,
	getUserById,
	listUsers,
	softDeleteUser,
	updateUser,
};
