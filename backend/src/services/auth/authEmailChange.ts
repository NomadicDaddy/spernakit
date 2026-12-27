import { and, eq, isNull } from 'drizzle-orm';
import { createHash, randomBytes } from 'node:crypto';

import { getConfig } from '../../config/configLoader.ts';
import { DEFAULT_REFRESH_TTL_MS, parseDurationMs } from '../../constants/auth.ts';
import { SERVICE_ERRORS } from '../../constants/serviceResults.ts';
import { getDb } from '../../db/index.ts';
import { emailChangeTokens } from '../../db/schema/emailChangeTokens.ts';
import { users } from '../../db/schema/users.ts';
import { endAllRefreshSessions } from '../../utils/auth/refreshSessions.ts';
import { revokeAllUserTokens } from '../../utils/auth/tokenBlacklist.ts';
import { isRawUniqueViolation } from '../../utils/errorResponse.ts';
import { logAuth } from '../../utils/logger.ts';
import { normalizeEmail } from '../../utils/validation.ts';
import { invalidateUserProfileCache } from '../user/userCrudHelpers.ts';
import { verifyPassword } from './authCore.ts';
import { cancelPendingEmailChanges } from './pendingCredentialTokens.ts';

function generateSecurityToken(expiryMs: number): {
	expiresAt: Date;
	token: string;
	tokenHash: string;
} {
	const token = randomBytes(32).toString('hex');
	const tokenHash = createHash('sha256').update(token).digest('hex');
	const expiresAt = new Date(Date.now() + expiryMs);
	return { expiresAt, token, tokenHash };
}

type RequestEmailChangeResult =
	| { newEmail: string; oldEmail: string; success: true; token: string }
	| {
			reason:
				| typeof SERVICE_ERRORS.EMAIL_TAKEN
				| typeof SERVICE_ERRORS.INVALID_PASSWORD
				| typeof SERVICE_ERRORS.USER_NOT_FOUND;
			success: false;
	  };

/**
 * Initiate an email change for an authenticated user.
 * Verifies the current password (step-up), checks the new address is not in use,
 * and creates a one-time confirmation token delivered out-of-band to the NEW address.
 * A new request replaces any earlier one, so only the newest link works.
 * The `users.email` column is NOT changed until the token is confirmed.
 *
 * @param userId - Authenticated user requesting the change
 * @param currentPassword - Plaintext current password for step-up verification
 * @param newEmail - Desired new email address (already validated by route schema)
 * @returns Result describing success (with plaintext token + old/new emails for mailers) or reason
 */
async function requestEmailChange(
	userId: number,
	currentPassword: string,
	newEmail: string,
): Promise<RequestEmailChangeResult> {
	const db = getDb();
	const config = getConfig();

	const user = db.select().from(users).where(eq(users.id, userId)).get();
	if (!user || user.isDeleted) {
		return { reason: SERVICE_ERRORS.USER_NOT_FOUND, success: false };
	}

	if (!(await verifyPassword(currentPassword, user.passwordHash))) {
		logAuth('warn', 'Email change denied: invalid password', { userId });
		return { reason: SERVICE_ERRORS.INVALID_PASSWORD, success: false };
	}

	const normalizedNewEmail = normalizeEmail(newEmail);

	if (normalizedNewEmail === user.email) {
		return { reason: SERVICE_ERRORS.EMAIL_TAKEN, success: false };
	}

	// Soft-deleted accounts keep their address in the all-rows users.email unique index, so they
	// count as holding it.
	const existing = db
		.select({ id: users.id })
		.from(users)
		.where(eq(users.email, normalizedNewEmail))
		.get();
	if (existing) {
		return { reason: SERVICE_ERRORS.EMAIL_TAKEN, success: false };
	}

	const { expiresAt, token, tokenHash } = generateSecurityToken(
		config.security.emailChangeTokenExpiryMs,
	);

	const requested = db.transaction((tx) => {
		// Verifying the password was awaited. If it changed meanwhile, the caller proved the old one.
		const current = tx
			.select({ passwordHash: users.passwordHash })
			.from(users)
			.where(eq(users.id, userId))
			.get();
		if (current?.passwordHash !== user.passwordHash) return false;
		cancelPendingEmailChanges(userId, tx);
		tx.insert(emailChangeTokens)
			.values({ expiresAt, newEmail: normalizedNewEmail, tokenHash, userId })
			.run();
		return true;
	});
	if (!requested) {
		logAuth('warn', 'Email change denied: password changed during the request', { userId });
		return { reason: SERVICE_ERRORS.INVALID_PASSWORD, success: false };
	}

	logAuth('info', 'Email change requested', { userId });
	return {
		newEmail: normalizedNewEmail,
		oldEmail: user.email,
		success: true,
		token,
	};
}

type ConfirmEmailChangeResult =
	| {
			reason: typeof SERVICE_ERRORS.EMAIL_TAKEN | typeof SERVICE_ERRORS.TOKEN_INVALID;
			success: false;
	  }
	| { success: true; userId: number };

/**
 * Confirm a pending email change using the one-time token delivered to the new address.
 * On success, updates `users.email`, sets `emailVerified = true` (address is proven reachable),
 * consumes the token, cancels any password-reset link sent to the old address, and revokes all
 * user sessions.
 *
 * @param token - Plaintext confirmation token from the email link
 * @returns Result describing success (with userId) or reason for rejection
 */
function confirmEmailChange(token: string): ConfirmEmailChangeResult {
	const db = getDb();
	const config = getConfig();
	const tokenHash = createHash('sha256').update(token).digest('hex');

	const record = db
		.select()
		.from(emailChangeTokens)
		.where(
			and(eq(emailChangeTokens.tokenHash, tokenHash), isNull(emailChangeTokens.consumedAt)),
		)
		.get();

	if (!record) {
		logAuth('debug', 'Email change confirm failed: token not found');
		return { reason: SERVICE_ERRORS.TOKEN_INVALID, success: false };
	}

	if (record.expiresAt < new Date()) {
		logAuth('debug', 'Email change confirm failed: token expired', { userId: record.userId });
		return { reason: SERVICE_ERRORS.TOKEN_INVALID, success: false };
	}

	const user = db.select().from(users).where(eq(users.id, record.userId)).get();
	if (!user || user.isDeleted) {
		logAuth('debug', 'Email change confirm failed: user missing', { userId: record.userId });
		return { reason: SERVICE_ERRORS.TOKEN_INVALID, success: false };
	}

	const takenSinceRequest = (): ConfirmEmailChangeResult => {
		logAuth('warn', 'Email change confirm failed: address taken since request', {
			userId: record.userId,
		});
		db.update(emailChangeTokens)
			.set({ consumedAt: new Date() })
			.where(eq(emailChangeTokens.id, record.id))
			.run();
		return { reason: SERVICE_ERRORS.EMAIL_TAKEN, success: false };
	};

	// Soft-deleted accounts hold their address in the all-rows unique index, so they collide too.
	const collision = db
		.select({ id: users.id })
		.from(users)
		.where(eq(users.email, record.newEmail))
		.get();
	if (collision && collision.id !== record.userId) {
		return takenSinceRequest();
	}

	try {
		db.transaction((tx) => {
			tx.update(users)
				.set({
					csrfToken: null,
					email: record.newEmail,
					emailVerified: true,
					resetToken: null,
					resetTokenExpiresAt: null,
					updatedAt: new Date(),
				})
				.where(eq(users.id, record.userId))
				.run();
			cancelPendingEmailChanges(record.userId, tx);
			// Revoking access tokens alone leaves every refresh family live, and the refresh route
			// checks only its own session row, so each browser would simply refresh back in.
			endAllRefreshSessions(record.userId, tx);
		});
	} catch (err: unknown) {
		// Claimed between the check and the write: the transaction rolled back, so consume the token
		// on its own instead of leaving it live, and answer EMAIL_TAKEN rather than a 500.
		if (isRawUniqueViolation(err, 'users.email') || isRawUniqueViolation(err, 'users_email')) {
			return takenSinceRequest();
		}
		throw err;
	}

	const refreshTtlMs = parseDurationMs(
		config.security.jwtRefreshExpiresIn,
		DEFAULT_REFRESH_TTL_MS,
	);
	revokeAllUserTokens(record.userId, new Date(Date.now() + refreshTtlMs));
	// The profile cache would otherwise serve the old address and verification for its TTL.
	invalidateUserProfileCache(record.userId);

	logAuth('info', 'Email change confirmed', { userId: record.userId });
	return { success: true, userId: record.userId };
}

export { confirmEmailChange, requestEmailChange };
