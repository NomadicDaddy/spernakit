import { Elysia, t } from 'elysia';
import jwt from 'jsonwebtoken';

import type { AuthPayload } from '../../plugins/auth.ts';

import { getConfig } from '../../config/configLoader.ts';
import { DEFAULT_REFRESH_TTL_MS, parseDurationMs } from '../../constants/auth.ts';
import { HTTP_STATUS } from '../../constants/httpStatus.ts';
import { SERVICE_ERRORS } from '../../constants/serviceResults.ts';
import {
	EMAIL_MAX_LENGTH,
	PASSWORD_MAX_LENGTH,
	PASSWORD_MIN_LENGTH,
	USERNAME_MAX_LENGTH,
	USERNAME_MIN_LENGTH,
	USERNAME_PATTERN,
} from '../../constants/validation.ts';
import { assertUser } from '../../guards/role.ts';
import { authPlugin, parseCookies } from '../../plugins/auth.ts';
import {
	changeUserPassword,
	getAuthSettings,
	requestEmailChange,
	resetStepUpAttempts,
} from '../../services/authService.ts';
import {
	sendEmailChangeConfirmation,
	sendEmailChangeNotification,
} from '../../services/emailService.ts';
import { updateUser, usernameExists } from '../../services/userService.ts';
import { dataResponse, successResponse } from '../../utils/apiResponse.ts';
import { clearAuthCookies } from '../../utils/auth/authHelpers.ts';
import { validatePasswordStrength } from '../../utils/auth/passwordValidation.ts';
import { revokeAccessToken, revokeAllUserTokens } from '../../utils/auth/tokenBlacklist.ts';
import { setCacheHeaders } from '../../utils/caching.ts';
import { sendEmailWithRetry } from '../../utils/emailRetry.ts';
import {
	AUTH_ERROR_CODES,
	badRequestError,
	conflictError,
	isUniqueConstraintError,
	notFoundError,
	VALIDATION_ERROR_CODES,
} from '../../utils/errorResponse.ts';
import { logger } from '../../utils/logger.ts';
import { refuseLimitedStepUp } from '../auth/step-up-guard.ts';
import {
	checkUsernameDocs,
	handleChangePasswordDocs,
	requestEmailChangeDocs,
	updateProfileDocs,
} from './profile.docs.ts';

interface ChangePasswordBody {
	currentPassword: string;
	newPassword: string;
}

interface ChangePasswordContext {
	body: ChangePasswordBody;
	request: Request;
	set: { headers: Record<string, number | string>; status?: number | string };
	user: AuthPayload | null;
}

async function handleChangePassword({ body, request, set, user }: ChangePasswordContext) {
	const authUser = assertUser(user);

	const { requireSpecialCharacter } = getAuthSettings();
	const passwordError = validatePasswordStrength(body.newPassword, {
		requireSpecialCharacter,
	});
	if (passwordError) {
		set.status = HTTP_STATUS.BAD_REQUEST;
		return badRequestError(passwordError, VALIDATION_ERROR_CODES.VALIDATION_WEAK_PASSWORD);
	}

	const refused = refuseLimitedStepUp(authUser.id, 'password', set);
	if (refused) return refused;

	const result = await changeUserPassword(authUser.id, body.currentPassword, body.newPassword);
	// Any other refusal comes after the current password was found right.
	if (result.error !== SERVICE_ERRORS.INVALID_CREDENTIALS)
		resetStepUpAttempts(authUser.id, 'password');

	if (!result.success) {
		if (result.error === SERVICE_ERRORS.USER_NOT_FOUND) {
			set.status = HTTP_STATUS.NOT_FOUND;
			return notFoundError('User');
		}
		set.status = HTTP_STATUS.BAD_REQUEST;
		if (result.error === SERVICE_ERRORS.INVALID_CREDENTIALS) {
			/*
			 * The service reports this one as a token, which used to travel to the browser as
			 * the literal string `invalid_credentials`. The reader is looking at three password
			 * fields and needs to know which one is wrong.
			 */
			return badRequestError(
				'Current password is incorrect',
				AUTH_ERROR_CODES.AUTH_CURRENT_PASSWORD_INVALID,
			);
		}
		return badRequestError(result.error ?? 'Password change failed');
	}

	const config = getConfig();

	// Revoke current access token to prevent use after password change
	const cookieHeader = request.headers.get('cookie');
	if (cookieHeader) {
		const cookies = parseCookies(cookieHeader);
		const accessToken = cookies[config.security.authCookieName];
		if (accessToken) {
			const decoded = jwt.decode(accessToken) as { exp?: number } | null;
			if (decoded?.exp) {
				revokeAccessToken(accessToken, decoded.exp, authUser.id);
			}
		}
	}

	// Revoke all tokens for this user (invalidates other sessions/devices)
	const refreshTtlMs = parseDurationMs(
		config.security.jwtRefreshExpiresIn,
		DEFAULT_REFRESH_TTL_MS,
	);
	revokeAllUserTokens(authUser.id, new Date(Date.now() + refreshTtlMs));

	clearAuthCookies(set, config.security);

	return successResponse();
}

interface EmailChangeBody {
	currentPassword: string;
	newEmail: string;
}

interface EmailChangeContext {
	body: EmailChangeBody;
	set: { headers: Record<string, number | string>; status?: number | string };
	user: AuthPayload | null;
}

async function handleEmailChangeRequest({ body, set, user }: EmailChangeContext) {
	const authUser = assertUser(user);
	const refused = refuseLimitedStepUp(authUser.id, 'password', set);
	if (refused) return refused;

	const result = await requestEmailChange(authUser.id, body.currentPassword, body.newEmail);
	if (result.success || result.reason !== SERVICE_ERRORS.INVALID_PASSWORD) {
		resetStepUpAttempts(authUser.id, 'password');
	}
	if (!result.success) {
		if (result.reason === SERVICE_ERRORS.INVALID_PASSWORD) {
			/*
			 * 400 rather than 401, matching the password change above. A 401 says the session
			 * is no longer good, and the client believes it: it refreshes the token and, if
			 * that fails, signs the user out. Nothing is wrong with the session here. One
			 * field of this form is wrong.
			 */
			set.status = HTTP_STATUS.BAD_REQUEST;
			return badRequestError(
				'Current password is incorrect',
				AUTH_ERROR_CODES.AUTH_CURRENT_PASSWORD_INVALID,
			);
		}
		if (result.reason === SERVICE_ERRORS.EMAIL_TAKEN) {
			set.status = HTTP_STATUS.CONFLICT;
			return conflictError('Email address is already in use');
		}
		set.status = HTTP_STATUS.NOT_FOUND;
		return notFoundError('User');
	}

	void sendEmailWithRetry('email-change-confirm', () =>
		sendEmailChangeConfirmation(result.newEmail, result.token),
	).catch((err) => logger.error({ err }, 'email-change-confirm dispatch failed'));
	void sendEmailWithRetry('email-change-notify', () =>
		sendEmailChangeNotification(result.oldEmail, result.newEmail),
	).catch((err) => logger.error({ err }, 'email-change-notify dispatch failed'));

	return dataResponse({ pending: true });
}

const usersProfileRoutes = new Elysia({
	detail: { tags: ['Users'] },
	prefix: '/users',
})
	.use(authPlugin)
	.put(
		'/me',
		({ body, set, user }) => {
			const authUser = assertUser(user);
			try {
				const updated = updateUser(authUser.id, {
					...(body.username !== undefined && { username: body.username }),
					updatedBy: authUser.id,
				});
				if (!updated) {
					set.status = HTTP_STATUS.NOT_FOUND;
					return notFoundError('User');
				}
				return dataResponse({
					email: updated.email,
					id: updated.id,
					role: updated.role,
					username: updated.username,
				});
			} catch (err) {
				if (isUniqueConstraintError(err)) {
					set.status = HTTP_STATUS.CONFLICT;
					return conflictError(err.message);
				}
				throw err;
			}
		},
		{
			body: t.Object({
				username: t.Optional(
					t.String({
						maxLength: USERNAME_MAX_LENGTH,
						minLength: USERNAME_MIN_LENGTH,
						pattern: USERNAME_PATTERN,
					}),
				),
			}),
			detail: updateProfileDocs,
			requireAuth: true,
		},
	)
	.post('/me/email-change', handleEmailChangeRequest, {
		body: t.Object({
			currentPassword: t.String({ maxLength: PASSWORD_MAX_LENGTH, minLength: 1 }),
			newEmail: t.String({ format: 'email', maxLength: EMAIL_MAX_LENGTH }),
		}),
		detail: requestEmailChangeDocs,
		requireAuth: true,
	})
	.put('/me/password', handleChangePassword, {
		body: t.Object({
			currentPassword: t.String({ maxLength: PASSWORD_MAX_LENGTH, minLength: 1 }),
			newPassword: t.String({
				maxLength: PASSWORD_MAX_LENGTH,
				minLength: PASSWORD_MIN_LENGTH,
			}),
		}),
		detail: handleChangePasswordDocs,
		requireAuth: true,
	})
	.get(
		'/check-username/:username',
		({ params, set, user }) => {
			setCacheHeaders(set, 'NO_CACHE');
			const authUser = assertUser(user);
			const taken = usernameExists(params.username, authUser.id);
			return dataResponse({ available: !taken });
		},
		{
			detail: checkUsernameDocs,
			params: t.Object({
				username: t.String({
					maxLength: USERNAME_MAX_LENGTH,
					minLength: USERNAME_MIN_LENGTH,
					pattern: USERNAME_PATTERN,
				}),
			}),
			requireAuth: true,
		},
	);

export { usersProfileRoutes };
