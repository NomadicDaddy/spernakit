import type { SendEmailResult } from '../email/emailTypes.ts';

import { logger } from '../../utils/logger.ts';
import { sendVerificationEmail } from '../emailService.ts';
import { generateEmailVerificationToken } from './authPasswordReset.ts';

/**
 * Create a new verification token for a user and mail its link to the address stored for them.
 * The token replaces any earlier one, so only the newest link works. It is created before this
 * returns, so a database failure throws here and only the mail is left to wait for.
 *
 * @param userId - The user whose address is to be verified
 * @returns The outcome of the mail, or null when the user is missing or deleted
 */
function sendVerificationForUser(userId: number): null | Promise<SendEmailResult> {
	const created = generateEmailVerificationToken(userId);
	return created && sendVerificationEmail(created.email, created.token);
}

/**
 * The same for a request that has already done its work and doesn't wait for the mail server. Never
 * rejects: a failure is only logged, by the user's id and never with the address or the token.
 *
 * @param userId - The user whose address is to be verified
 */
async function startVerificationForUser(userId: number): Promise<void> {
	try {
		await sendVerificationForUser(userId);
	} catch (err) {
		logger.error({ err, userId }, 'Failed to send verification email');
	}
}

export { sendVerificationForUser, startVerificationForUser };
