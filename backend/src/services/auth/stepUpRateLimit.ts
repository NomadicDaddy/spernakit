import { eq } from 'drizzle-orm';

import { getConfig } from '../../config/configLoader.ts';
import { STEP_UP_MAX_ATTEMPTS, STEP_UP_WINDOW_MS } from '../../constants/rateLimit.ts';
import { getDb } from '../../db/index.ts';
import { rateLimitEntries } from '../../db/schema/rateLimitEntries.ts';
import { checkRouteLimit, createRateLimitStore } from '../../plugins/rateLimit/index.ts';

const stepUpStore = createRateLimitStore();

/** What a signed-in user is asked to prove again; each has a count of its own. */
type StepUpProof = 'mfa-code' | 'password';

function getStepUpRateLimitKey(userId: number, proof: StepUpProof): string {
	return `step-up:${proof}:user:${userId}`;
}

/**
 * Count one try at the current password or an MFA code that a signed-in user is asked for again.
 *
 * Every route that asks for the same proof shares its budget, so a stolen session cannot go on
 * guessing through one after using up another. It is separate from the counts at sign-in, so
 * whoever holds that session cannot lock the owner out of signing in.
 *
 * @param userId - ID of the signed-in user
 * @param proof - What is being tried
 * @returns Seconds until the next try is allowed, or null when this one may go ahead
 */
function countStepUpAttempt(userId: number, proof: StepUpProof): null | number {
	stepUpStore.startCleanup();
	const result = checkRouteLimit(
		stepUpStore,
		getStepUpRateLimitKey(userId, proof),
		STEP_UP_MAX_ATTEMPTS,
		STEP_UP_WINDOW_MS,
	);
	return result.limited ? (result.retryAfter ?? 0) : null;
}

/**
 * Give a user the whole budget back, once what was asked for has been verified.
 *
 * @param userId - ID of the signed-in user
 * @param proof - What was verified
 */
function resetStepUpAttempts(userId: number, proof: StepUpProof): void {
	const key = getStepUpRateLimitKey(userId, proof);
	if (getConfig().rateLimit.backend === 'database') {
		getDb().delete(rateLimitEntries).where(eq(rateLimitEntries.key, key)).run();
		return;
	}
	stepUpStore.reset(key);
}

export { countStepUpAttempt, resetStepUpAttempts };
export type { StepUpProof };
