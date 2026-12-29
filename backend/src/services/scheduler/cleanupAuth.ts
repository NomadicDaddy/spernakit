import { and, eq, isNotNull, lt, or, sql } from 'drizzle-orm';

import { getConfig } from '../../config/configLoader.ts';
import { MAX_CLEANUP_BATCH_SIZE } from '../../constants/scheduler.ts';
import { getDb } from '../../db/index.ts';
import { emailChangeTokens } from '../../db/schema/emailChangeTokens.ts';
import { notifications } from '../../db/schema/notifications.ts';
import { refreshSessions } from '../../db/schema/refreshSessions.ts';
import { users } from '../../db/schema/users.ts';
import { cleanupExpiredBlacklistEntries } from '../../utils/auth/tokenBlacklist.ts';
import { logScheduler } from '../../utils/logger.ts';
import { log as logAudit } from '../auditService.ts';
import { cleanupExpiredPKCECodes } from '../oauth/oauthProviderService.ts';
import {
	createBatchCleanupTask,
	cutoffDate,
	type DbClient,
	isRetentionDisabled,
	MAX_CLEANUP_BATCHES,
	retentionDisabledResult,
} from './cleanupUtils.ts';

function batchTokenUpdate(
	db: DbClient,
	condition: ReturnType<typeof and>,
	updates: Record<string, unknown>,
	now: Date,
): number {
	const idsToUpdate = db
		.select({ id: users.id })
		.from(users)
		.where(condition)
		.limit(MAX_CLEANUP_BATCH_SIZE)
		.all()
		.map((row) => row.id);

	if (idsToUpdate.length === 0) return 0;

	db.update(users)
		.set({ ...updates, updatedAt: now })
		.where(sql`${users.id} IN ${idsToUpdate}`)
		.run();

	return idsToUpdate.length;
}

/**
 * Remove expired and used requests for a new email address. A used link and an unknown one get the
 * same answer, so nothing reads a used row again, and each holds the address somebody asked for.
 */
const cleanupEmailChanges = createBatchCleanupTask({
	deleteBatch: (batchDb, batchNow) => {
		const idsToDelete = batchDb
			.select({ id: emailChangeTokens.id })
			.from(emailChangeTokens)
			.where(
				or(
					lt(emailChangeTokens.expiresAt, batchNow),
					isNotNull(emailChangeTokens.consumedAt),
				),
			)
			.limit(MAX_CLEANUP_BATCH_SIZE)
			.all()
			.map((row) => row.id);

		if (idsToDelete.length === 0) return 0;

		batchDb
			.delete(emailChangeTokens)
			.where(sql`${emailChangeTokens.id} IN ${idsToDelete}`)
			.run();

		return idsToDelete.length;
	},
	taskName: 'Used and expired email change cleanup',
});

function tokenCleanupTask(): {
	emailChangesCleaned: number;
	refreshTokensCleaned: number;
	resetTokensCleaned: number;
} {
	const db = getDb();
	const now = new Date();

	const resetCondition = and(isNotNull(users.resetToken), lt(users.resetTokenExpiresAt, now));
	let resetTokensCleaned = 0;
	let batches = 0;
	let batchCleaned = batchTokenUpdate(
		db,
		resetCondition,
		{ resetToken: null, resetTokenExpiresAt: null },
		now,
	);
	while (batchCleaned > 0 && batches < MAX_CLEANUP_BATCHES) {
		resetTokensCleaned += batchCleaned;
		batches++;
		batchCleaned = batchTokenUpdate(
			db,
			resetCondition,
			{ resetToken: null, resetTokenExpiresAt: null },
			now,
		);
	}

	if (batches >= MAX_CLEANUP_BATCHES) {
		logScheduler('warn', 'Reset token cleanup hit batch cap, remaining work deferred', {
			batches,
			resetTokensCleaned,
		});
	}

	// Rotated rows are kept until they expire so a replay can still be recognised; past that the
	// refresh JWT has expired too, and the row proves nothing.
	const refreshTokensCleaned = createBatchCleanupTask({
		deleteBatch: (batchDb, batchNow) => {
			const idsToDelete = batchDb
				.select({ id: refreshSessions.id })
				.from(refreshSessions)
				.where(lt(refreshSessions.expiresAt, batchNow))
				.limit(MAX_CLEANUP_BATCH_SIZE)
				.all()
				.map((row) => row.id);

			if (idsToDelete.length === 0) return 0;

			batchDb
				.delete(refreshSessions)
				.where(sql`${refreshSessions.id} IN ${idsToDelete}`)
				.run();

			return idsToDelete.length;
		},
		taskName: 'Expired refresh token cleanup',
	})().cleaned;

	const emailChangesCleaned = cleanupEmailChanges().cleaned;

	const blacklistResult = cleanupExpiredBlacklistEntries();

	// Clean up expired PKCE code verifiers (OAuth flow state)
	cleanupExpiredPKCECodes();

	// Counts only, so the keys name no secret: the log hook redacts any value under a token-named key.
	logScheduler('info', 'Token cleanup task completed', {
		blacklistBatches: blacklistResult.batches,
		blacklistCleaned: blacklistResult.cleaned,
		emailChangesCleaned,
		refreshCleaned: refreshTokensCleaned,
		resetCleaned: resetTokensCleaned,
	});

	// Audit log for token purge (system-initiated, no userId)
	if (
		resetTokensCleaned > 0 ||
		refreshTokensCleaned > 0 ||
		emailChangesCleaned > 0 ||
		blacklistResult.cleaned > 0
	) {
		logAudit({
			action: 'SYSTEM_CLEANUP token_purge',
			details: {
				blacklistCleaned: blacklistResult.cleaned,
				emailChangesCleaned,
				refreshTokensCleaned,
				resetTokensCleaned,
			},
			entityType: 'users',
		});
	}

	return { emailChangesCleaned, refreshTokensCleaned, resetTokensCleaned };
}

function notificationsCleanupTask(): {
	batches: number;
	cleaned: number;
} {
	const config = getConfig();
	if (isRetentionDisabled(config.retention.notificationsDays)) {
		return retentionDisabledResult('Notifications cleanup task');
	}
	return createBatchCleanupTask({
		deleteBatch: (db, now) => {
			const cutoff = cutoffDate(now, config.retention.notificationsDays);
			const idsToDelete = db
				.select({ id: notifications.id })
				.from(notifications)
				.where(and(eq(notifications.isDeleted, true), lt(notifications.deletedAt, cutoff)))
				.limit(MAX_CLEANUP_BATCH_SIZE)
				.all()
				.map((row) => row.id);

			if (idsToDelete.length === 0) return 0;

			db.delete(notifications)
				.where(sql`${notifications.id} IN ${idsToDelete}`)
				.run();

			return idsToDelete.length;
		},
		taskName: 'Notifications cleanup task',
	})();
}

export { notificationsCleanupTask, tokenCleanupTask };
