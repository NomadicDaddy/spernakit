import type { NotificationType } from 'spernakit-shared';

import { and, count, eq, inArray, isNull, or, sql } from 'drizzle-orm';

import { getDb } from '../../db/index.ts';
import { notifications } from '../../db/schema/notifications.ts';
import { users } from '../../db/schema/users.ts';
import { hasMinimumRole, ROLE_HIERARCHY, type UserRole } from '../../types/roles.ts';
import { isDefined } from '../../utils/dbHelpers.ts';
import { logger } from '../../utils/logger.ts';
import { broadcastToUser } from '../websocketService.ts';

const MAX_BROADCAST_BATCH_SIZE = 100;

interface BroadcastInput {
	createdBy?: number;
	message: string;
	/** Reach this role and every higher one. */
	minimumRole?: UserRole;
	/** Reach this role only. */
	roleFilter?: UserRole;
	title: string;
	type: NotificationType;
}

/**
 * The roles a minimum role stands for.
 *
 * @param minimumRole - The lowest role to include
 * @returns That role and every higher one
 */
function rolesAtOrAbove(minimumRole: UserRole): UserRole[] {
	return (Object.keys(ROLE_HIERARCHY) as UserRole[]).filter((role) =>
		hasMinimumRole(role, minimumRole),
	);
}

/**
 * Broadcast a notification to all users, optionally filtered by role.
 * All rows are stored in one transaction, so a failure part-way stores none and a retry cannot
 * notify anybody twice. Open sessions are told only after it commits.
 *
 * @param input - Broadcast data
 * @returns Number of notifications created
 */
function broadcast(input: BroadcastInput): number {
	const db = getDb();

	const userConditions = [eq(users.isDeleted, false)];
	if (input.roleFilter) {
		userConditions.push(eq(users.role, input.roleFilter));
	}
	if (input.minimumRole) {
		userConditions.push(inArray(users.role, rolesAtOrAbove(input.minimumRole)));
	}

	const where = and(...userConditions);

	const created = db.transaction((tx) => {
		const recipients = tx
			.select({ id: users.id })
			.from(users)
			.where(where)
			.orderBy(users.id)
			.all();

		if (recipients.length > MAX_BROADCAST_BATCH_SIZE) {
			logger.info(
				{ batchSize: MAX_BROADCAST_BATCH_SIZE, totalUsers: recipients.length },
				'Notification broadcast processing in batches',
			);
		}

		const stored: { id: number; userId: number }[] = [];
		for (let start = 0; start < recipients.length; start += MAX_BROADCAST_BATCH_SIZE) {
			const rows = recipients.slice(start, start + MAX_BROADCAST_BATCH_SIZE).map((user) => ({
				...(input.createdBy ? { createdBy: input.createdBy } : {}),
				message: input.message,
				title: input.title,
				type: input.type,
				userId: user.id,
			}));
			const inserted = tx
				.insert(notifications)
				.values(rows)
				.returning({ id: notifications.id, userId: notifications.userId })
				.all();
			stored.push(...inserted);
		}
		return stored;
	});

	for (const { id, userId } of created) {
		broadcastToUser(userId, {
			data: { id, message: input.message, title: input.title, type: input.type },
			type: 'notification',
		});
	}

	return created.length;
}

/**
 * Get notification statistics for a user.
 * Uses a single query with conditional aggregation for efficiency.
 *
 * @param userId - User ID
 * @param workspaceId - Optional workspace ID to filter by
 * @returns Statistics with total, read, unread counts and breakdown by type
 */
function getStatistics(
	userId: number,
	workspaceId?: null | number,
): { byType: Record<string, number>; read: number; total: number; unread: number } {
	const db = getDb();
	const baseConditions = [eq(notifications.userId, userId), eq(notifications.isDeleted, false)];
	if (isDefined(workspaceId)) {
		baseConditions.push(
			or(eq(notifications.workspaceId, workspaceId), isNull(notifications.workspaceId))!,
		);
	}
	const base = and(...baseConditions);

	const rows = db
		.select({
			readCount: sql<number>`COUNT(CASE WHEN ${notifications.readAt} IS NOT NULL THEN 1 END)`,
			totalCount: count(),
			type: notifications.type,
		})
		.from(notifications)
		.where(base)
		.groupBy(notifications.type)
		.all();

	let total = 0;
	let read = 0;
	const byType: Record<string, number> = {};

	for (const row of rows) {
		total += row.totalCount;
		read += row.readCount;
		byType[row.type] = row.totalCount;
	}

	return { byType, read, total, unread: total - read };
}

export { broadcast, getStatistics };
export type { BroadcastInput, NotificationType };
