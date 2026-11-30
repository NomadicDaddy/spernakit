import { and, eq, inArray } from 'drizzle-orm';

import { getDb } from '../../db/index.ts';
import { users } from '../../db/schema/users.ts';
import { workspaceMembers } from '../../db/schema/workspaces.ts';
import { unsubscribeUserFromChannel } from '../websocket/wsConnections.ts';

/** Safety cap for workspace member queries to prevent runaway results. */
const MAX_WORKSPACE_MEMBERS = 500;

interface MemberRecord {
	/** The member's email, so a member row can identify a person without printing their row id. */
	email: string;
	joinedAt: string;
	role: string;
	userId: number;
	username: string;
	workspaceId: number;
}

function findMembership(workspaceId: number, userId: number): { id: number } | undefined {
	const db = getDb();
	return db
		.select({ id: workspaceMembers.id })
		.from(workspaceMembers)
		.where(
			and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.userId, userId)),
		)
		.get();
}

function getMembers(workspaceId: number): MemberRecord[] {
	const db = getDb();

	const rows = db
		.select({
			email: users.email,
			joinedAt: workspaceMembers.joinedAt,
			role: workspaceMembers.role,
			userId: workspaceMembers.userId,
			username: users.username,
			workspaceId: workspaceMembers.workspaceId,
		})
		.from(workspaceMembers)
		.innerJoin(users, eq(users.id, workspaceMembers.userId))
		.where(and(eq(workspaceMembers.workspaceId, workspaceId), eq(users.isDeleted, false)))
		.limit(MAX_WORKSPACE_MEMBERS)
		.all();

	return rows.map((r) => ({
		email: r.email,
		joinedAt: r.joinedAt.toISOString(),
		role: r.role,
		userId: r.userId,
		username: r.username,
		workspaceId: r.workspaceId,
	}));
}

/**
 * What a member add did, rather than whether it worked.
 *
 * A single boolean cannot carry this: a refusal because the user is already in the workspace and a
 * refusal because there is no such user are different answers, and a caller that collapses them
 * reports one of them wrongly. The bulk path has always distinguished them.
 */
type AddMemberOutcome = 'added' | 'already-member' | 'no-such-user';

function addMember(
	workspaceId: number,
	userId: number,
	role: 'ADMIN' | 'MANAGER' | 'OPERATOR' | 'VIEWER',
	performedBy?: number,
): AddMemberOutcome {
	const db = getDb();

	// The user is looked at before the membership, in the order `bulkAddMembers` looks at them: a
	// membership row for an account that is not there is not a state this table can reach, so
	// asking about the account first is what keeps the two paths saying the same thing.
	const targetUser = db
		.select({ isDeleted: users.isDeleted })
		.from(users)
		.where(eq(users.id, userId))
		.get();
	if (!targetUser || targetUser.isDeleted) return 'no-such-user';

	if (findMembership(workspaceId, userId)) return 'already-member';

	db.insert(workspaceMembers)
		.values({ ...(performedBy ? { createdBy: performedBy } : {}), role, userId, workspaceId })
		.run();

	return 'added';
}

function removeMember(workspaceId: number, userId: number): boolean {
	const db = getDb();

	const existing = findMembership(workspaceId, userId);
	if (!existing) return false;

	db.delete(workspaceMembers).where(eq(workspaceMembers.id, existing.id)).run();
	// The removed user's open sockets stop receiving this workspace's events at once, rather than
	// at their next broadcast or periodic check.
	unsubscribeUserFromChannel(userId, `workspace:${workspaceId}`);
	return true;
}

function updateMemberRole(
	workspaceId: number,
	userId: number,
	role: 'ADMIN' | 'MANAGER' | 'OPERATOR' | 'VIEWER',
	performedBy?: number,
): boolean {
	const db = getDb();

	const existing = findMembership(workspaceId, userId);
	if (!existing) return false;

	db.update(workspaceMembers)
		.set({ role, updatedAt: new Date(), ...(performedBy ? { updatedBy: performedBy } : {}) })
		.where(eq(workspaceMembers.id, existing.id))
		.run();

	return true;
}

function isWorkspaceMember(workspaceId: number, userId: number): boolean {
	return findMembership(workspaceId, userId) !== undefined;
}

/**
 * Get a user's workspace-level role.
 * Lightweight single-column query optimized for guard use.
 *
 * @param workspaceId - Workspace ID
 * @param userId - User ID
 * @returns The membership role string, or null if not a member
 */
function getMembershipRole(workspaceId: number, userId: number): null | string {
	const db = getDb();
	const row = db
		.select({ role: workspaceMembers.role })
		.from(workspaceMembers)
		.where(
			and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.userId, userId)),
		)
		.get();
	return row?.role ?? null;
}

/**
 * Batched variant of {@link getMembershipRole} for bulk callers that need roles
 * for many users at once. Issues a single SELECT with `userId IN (...)` rather
 * than N sequential lookups.
 *
 * @param workspaceId - Workspace ID
 * @param userIds - User IDs to resolve (empty → empty map, no query issued)
 * @returns Map keyed by userId with the user's role; non-members are absent
 */
function getMembershipRoles(workspaceId: number, userIds: number[]): Map<number, string> {
	if (userIds.length === 0) return new Map();
	const db = getDb();
	const rows = db
		.select({ role: workspaceMembers.role, userId: workspaceMembers.userId })
		.from(workspaceMembers)
		.where(
			and(
				eq(workspaceMembers.workspaceId, workspaceId),
				inArray(workspaceMembers.userId, userIds),
			),
		)
		.all();
	return new Map(rows.map((r) => [r.userId, r.role]));
}

export {
	addMember,
	getMembers,
	getMembershipRole,
	getMembershipRoles,
	isWorkspaceMember,
	removeMember,
	updateMemberRole,
};
export type { AddMemberOutcome, MemberRecord };
