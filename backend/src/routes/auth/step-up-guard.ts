import type { ErrorResponse } from '../../utils/errorResponse.ts';

import { HTTP_STATUS } from '../../constants/httpStatus.ts';
import { countStepUpAttempt, type StepUpProof } from '../../services/authService.ts';
import { rateLimitError } from '../../utils/errorResponse.ts';

interface SetContext {
	headers: Record<string, number | string>;
	status?: number | string;
}

/**
 * Count a try at the current password or an MFA code, and refuse it once the user has none left.
 *
 * Call it before the check, so tries sent side by side are all counted, and call
 * `resetStepUpAttempts` once it has proved right.
 *
 * @param userId - ID of the signed-in user
 * @param proof - What is being tried
 * @param set - The response to put the status and Retry-After on
 * @returns The 429 body to answer with, or null when it may be checked
 */
function refuseLimitedStepUp(
	userId: number,
	proof: StepUpProof,
	set: SetContext,
): ErrorResponse | null {
	const retryAfter = countStepUpAttempt(userId, proof);
	if (retryAfter === null) return null;
	set.status = HTTP_STATUS.TOO_MANY_REQUESTS;
	set.headers['Retry-After'] = String(retryAfter);
	return rateLimitError(retryAfter);
}

export { refuseLimitedStepUp };
