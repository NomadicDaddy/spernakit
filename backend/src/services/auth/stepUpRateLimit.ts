import { eq } from 'drizzle-orm';

import { getConfig } from '../../config/configLoader.ts';
import {
	STEP_UP_PASSWORD_MAX_ATTEMPTS,
	STEP_UP_PASSWORD_WINDOW_MS,
} from '../../constants/rateLimit.ts';
import { getDb } from '../../db/index.ts';
import { rateLimitEntries } from '../../db/schema/rateLimitEntries.ts';
import { checkRouteLimit, createRateLimitStore } from '../../plugins/rateLimit/index.ts';

const stepUpStore = createRateLimitStore();

function getStepUpRateLimitKey(userId: number): string {
	return `step-up:user:${userId}`;
}

/**
 * Count one try at the current password a signed-in user is asked for again.
 *
 * Changing the password, changing the email and setting up MFA share the budget, so a stolen
 * session cannot guess the password through one after using up another. It is separate from the
 * sign-in lockout, so whoever holds that session cannot lock the owner out of signing in.
 *
 * @param userId - ID of the signed-in user
 * @returns Seconds until the next try is allowed, or null when this one may go ahead
 */
function countStepUpAttempt(userId: number): null | number {
	stepUpStore.startCleanup();
	const result = checkRouteLimit(
		stepUpStore,
		getStepUpRateLimitKey(userId),
		STEP_UP_PASSWORD_MAX_ATTEMPTS,
		STEP_UP_PASSWORD_WINDOW_MS,
	);
	return result.limited ? (result.retryAfter ?? 0) : null;
}

/**
 * Give a user the whole budget back, once the current password has been verified.
 *
 * @param userId - ID of the signed-in user
 */
function resetStepUpAttempts(userId: number): void {
	const key = getStepUpRateLimitKey(userId);
	if (getConfig().rateLimit.backend === 'database') {
		getDb().delete(rateLimitEntries).where(eq(rateLimitEntries.key, key)).run();
		return;
	}
	stepUpStore.reset(key);
}

export { countStepUpAttempt, resetStepUpAttempts };
