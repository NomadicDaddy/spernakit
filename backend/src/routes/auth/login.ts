import { Elysia, t } from 'elysia';
import jwt from 'jsonwebtoken';

import type { ErrorCode } from '../../constants/errorCodes.ts';

import { getConfig } from '../../config/configLoader.ts';
import { HTTP_STATUS } from '../../constants/httpStatus.ts';
import { PASSWORD_MAX_LENGTH } from '../../constants/validation.ts';
import { authPlugin, parseCookies, verifyAccessToken } from '../../plugins/auth.ts';
import { publishResolvedUser, resolveUserFromRequest } from '../../plugins/authRequest.ts';
import { csrfPlugin, generateAndStoreCsrfToken } from '../../plugins/csrf.ts';
import {
	getMfaStatus,
	isLoginSuccess,
	issueMfaChallengeToken,
	login,
	type LoginFailureReason,
} from '../../services/authService.ts';
import { trackEvent } from '../../services/metricsService.ts';
import { dataResponse, successResponse } from '../../utils/apiResponse.ts';
import {
	clearAuthCookies,
	impersonationStashCookieName,
	setAuthCookies,
} from '../../utils/auth/authHelpers.ts';
import { endRefreshFamily } from '../../utils/auth/refreshSessions.ts';
import { revokeAccessToken } from '../../utils/auth/tokenBlacklist.ts';
import { setCacheHeaders } from '../../utils/caching.ts';
import { getClientIp } from '../../utils/clientIp.ts';
import {
	AUTH_ERROR_CODES,
	serviceUnavailableError,
	unauthorizedError,
} from '../../utils/errorResponse.ts';
import { logAuth } from '../../utils/logger.ts';
import { loginDocs, logoutDocs } from './login.docs.ts';
import { startSignIn } from './session-helpers.ts';

// All failure reasons return generic 'Invalid credentials' to prevent user enumeration.
// The actual failure reason is logged server-side for security monitoring.
// The 'expired' case also returns AUTH_INVALID_CREDENTIALS to prevent enumeration;
// the /auth/me endpoint exposes requiresPasswordChange for legitimate post-login prompts.
const LOGIN_ERROR_MESSAGES: Record<LoginFailureReason, string> = {
	deleted: 'Invalid credentials',
	expired: 'Invalid credentials',
	invalid: 'Invalid credentials',
	locked: 'Invalid credentials',
};

const LOGIN_ERROR_CODES: Record<LoginFailureReason, ErrorCode> = {
	deleted: AUTH_ERROR_CODES.AUTH_INVALID_CREDENTIALS,
	expired: AUTH_ERROR_CODES.AUTH_INVALID_CREDENTIALS,
	invalid: AUTH_ERROR_CODES.AUTH_INVALID_CREDENTIALS,
	locked: AUTH_ERROR_CODES.AUTH_INVALID_CREDENTIALS,
};

interface LoginBody {
	password: string;
	username: string;
}

interface LoginContext {
	body: LoginBody;
	request: Request;
	set: { headers: Record<string, number | string>; status?: number | string };
}

async function handleLogin({ body, request, set }: LoginContext) {
	const config = getConfig();
	const ip = getClientIp(request);

	const result = await login(body.username, body.password, ip);
	if (!isLoginSuccess(result)) {
		set.status = HTTP_STATUS.UNAUTHORIZED;
		return unauthorizedError(
			LOGIN_ERROR_MESSAGES[result.reason],
			LOGIN_ERROR_CODES[result.reason],
		);
	}

	const mfaStatus = getMfaStatus(result.payload.id);
	if (mfaStatus?.isEnabled) {
		const mfaToken = issueMfaChallengeToken(result.payload.id);
		if (mfaToken !== null) {
			setCacheHeaders(set, 'NO_CACHE');
			trackEvent({
				eventCategory: 'user_action',
				eventName: 'mfa_challenge_issued',
				userId: result.payload.id,
			});
			return dataResponse({ mfaRequired: true, mfaToken });
		}
		logAuth('error', 'MFA enabled for user but challenge signing is unavailable', {
			userId: result.payload.id,
		});
		set.status = HTTP_STATUS.SERVICE_UNAVAILABLE;
		setCacheHeaders(set, 'NO_CACHE');
		return serviceUnavailableError(
			'MFA is not configured on this server. Contact an administrator.',
			AUTH_ERROR_CODES.AUTH_MFA_NOT_CONFIGURED,
		);
	}

	const tokens = startSignIn(result.payload);

	const csrfToken = await generateAndStoreCsrfToken(result.payload.id);

	setAuthCookies(set, config.security, tokens);

	// Publish the identity for the audit plugin: the auth cookie goes out on the
	// RESPONSE, so onAfterResponse has nothing on the request to resolve.
	publishResolvedUser(request, result.payload);

	if (csrfToken) {
		set.headers['X-CSRF-Token'] = csrfToken;
	}

	setCacheHeaders(set, 'NO_CACHE');

	trackEvent({
		eventCategory: 'user_action',
		eventName: 'login',
		userId: result.payload.id,
	});

	return dataResponse({
		email: result.email,
		id: result.payload.id,
		requiresPasswordChange: result.requiresPasswordChange,
		role: result.payload.role,
		roleLabels: config.roles,
		username: result.username,
	});
}

interface LogoutContext {
	request: Request;
	set: { headers: Record<string, number | string>; status?: number | string };
}

/** End one access token and the sign-in it belongs to. A value that is no valid token is ignored. */
function endAccessToken(accessToken: string): void {
	const payload = verifyAccessToken(accessToken);
	if (!payload) return;

	// End this sign-in only. The user's other browsers keep their own families, and the CSRF
	// signing secret is shared by all of them, so neither is touched here.
	if (payload.sid) endRefreshFamily(payload.sid);

	const decoded = jwt.decode(accessToken) as { exp?: number } | null;
	if (!decoded?.exp) return;

	revokeAccessToken(accessToken, decoded.exp, payload.id);
}

function revokeAccessTokenFromRequest(request: Request): void {
	const { authCookieName } = getConfig().security;
	const cookieHeader = request.headers.get('cookie');
	if (!cookieHeader) return;

	// During impersonation the SYSOP's own token waits in a second cookie. Signing out ends both.
	const cookies = parseCookies(cookieHeader);
	for (const name of [authCookieName, impersonationStashCookieName(authCookieName)]) {
		const accessToken = cookies[name];
		if (accessToken) endAccessToken(accessToken);
	}
}

function handleLogout({ request, set }: LogoutContext) {
	const config = getConfig();
	// Publish the identity for the audit plugin before the token is revoked: onAfterResponse
	// resolves the actor from the cookie, which rejects a revoked token, so without this the
	// sign-out row lands attributed to no one. Resolved with the same revocation-aware check the
	// plugin uses, so replaying an already-revoked token credits nobody.
	const actor = resolveUserFromRequest(request);
	if (actor) publishResolvedUser(request, actor);
	revokeAccessTokenFromRequest(request);
	clearAuthCookies(set, config.security);
	setCacheHeaders(set, 'NO_CACHE');
	return successResponse();
}

const authLoginRoutes = new Elysia({ detail: { tags: ['Auth'] }, prefix: '/auth' })
	.use(authPlugin)
	.use(csrfPlugin)
	.post('/login', handleLogin, {
		body: t.Object({
			password: t.String({ maxLength: PASSWORD_MAX_LENGTH, minLength: 1 }),
			username: t.String({ maxLength: 255, minLength: 1 }),
		}),
		detail: loginDocs,
	})
	.post('/logout', handleLogout, {
		detail: logoutDocs,
	});

export { authLoginRoutes };
