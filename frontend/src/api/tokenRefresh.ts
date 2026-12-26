import { lazyToast } from '@/lib/lazyToast';
import { WebSocketManager } from '@/lib/websocket/manager';
import { isAnonymousPath } from '@/routes/publicPaths';
import { useAuthStore } from '@/stores/authStore';

import { ApiError } from './apiError';
import { getCommonHeaders, getCsrfHeader } from './requestHelpers';
import { DEFAULT_API_TIMEOUT_MS, fetchWithRetry, withTimeout } from './retryHandler';

/**
 * How a refresh ended. Only `rejected` (the server refused the refresh token, 401 or 403) means
 * the session is over. `transient` (429, a 5xx, a network failure) says nothing about the session,
 * so it must not sign the user out: a rate limit or a restart would otherwise do exactly that.
 */
type RefreshOutcome = 'ok' | 'rejected' | 'transient';

let refreshPromise: null | Promise<RefreshOutcome> = null;
let isLoggingOut = false;

/** Reset the logging-out guard. Call when the user explicitly logs in. */
function resetLoggingOutGuard(): void {
	isLoggingOut = false;
}

/**
 * Requests whose 401 refuses the credentials they carry and says nothing about a session. A wrong
 * MFA code belongs here: treating it as an expired session sent the user back to the password page.
 */
const CREDENTIAL_CHECKS: readonly string[] = [
	'/api/v1/auth/login',
	'/api/v1/auth/mfa/verify',
	'/api/v1/auth/mfa/verify-recovery',
	'/api/v1/auth/refresh',
];

function isCredentialCheck(url: string): boolean {
	return CREDENTIAL_CHECKS.some((path) => url.endsWith(path));
}

/** The request whose 401 is read as "no session", so it may only pass on a 401 that means that. */
const SESSION_CHECK = '/api/v1/auth/me';

/** Name of the lock every tab of this origin takes before it refreshes. */
const REFRESH_LOCK_NAME = 'auth-refresh';

/** Ask the server to rotate the token pair. */
async function attemptRefresh(): Promise<RefreshOutcome> {
	let res: Response;
	try {
		res = await fetch('/api/v1/auth/refresh', {
			credentials: 'include',
			headers: { ...getCommonHeaders(), ...getCsrfHeader() },
			method: 'POST',
		});
	} catch {
		return 'transient';
	}
	if (res.status === 401 || res.status === 403) return 'rejected';
	if (!res.ok) return 'transient';

	const csrfToken = res.headers.get('X-CSRF-Token');
	if (csrfToken) {
		useAuthStore.getState().setCsrfToken(csrfToken);
	}
	return 'ok';
}

/**
 * Refresh under a lock shared by every tab of this origin.
 *
 * Tabs share the refresh cookie, and the server treats a second presentation of an already
 * rotated token as theft and ends the sign-in. Holding the lock means a tab that waits sends the
 * cookie the previous tab's refresh just set, never the one it rotated away. The lock exists only
 * when navigator.locks does: a secure context (HTTPS or localhost) in a browser with the Web Locks
 * API. Without it, for any reason, the refresh runs unguarded, and two tabs refreshing at once can
 * end the sign-in.
 */
function refreshAcrossTabs(): Promise<RefreshOutcome> {
	const locks = (navigator as Partial<Navigator>).locks;
	if (!locks) return attemptRefresh();
	return locks.request(REFRESH_LOCK_NAME, attemptRefresh);
}

/** Deduplicate concurrent refresh calls so only one in-flight request exists per tab. */
function deduplicateRefresh(): Promise<RefreshOutcome> {
	if (!refreshPromise) {
		refreshPromise = refreshAcrossTabs().finally(() => {
			refreshPromise = null;
		});
	}

	return refreshPromise;
}

/** Retry a request with fresh CSRF headers after a successful token refresh. */
async function retryWithFreshToken(url: string, options: RequestInit): Promise<Response> {
	const existingHeaders = (options.headers ?? {}) as Record<string, string>;
	const freshHeaders = { ...existingHeaders, ...getCsrfHeader() };
	const { cleanup, signal } = withTimeout(DEFAULT_API_TIMEOUT_MS);
	try {
		const res = await fetch(url, {
			...options,
			headers: freshHeaders,
			signal,
		});
		// Capture rotated CSRF token from the retry response so subsequent POSTs
		// don't carry a stale token. Without this, any 401→refresh→retry sequence
		// silently drops the new token issued by the backend on the retried request.
		const csrfToken = res.headers.get('X-CSRF-Token');
		if (csrfToken) {
			useAuthStore.getState().setCsrfToken(csrfToken);
		}
		return res;
	} finally {
		cleanup();
	}
}

/**
 * Handle session expiry by logging out and redirecting to login.
 *
 * Distinguishes between:
 * - Genuine session expiry (user was authenticated, token refresh failed)
 *   → redirect to /login?expired=1 so the login page can show "your session expired"
 * - Cold-start anonymous 401 (user never had a session, initial /auth/me returned 401)
 *   → redirect to plain /login with no query params
 *
 * Routes that render without a session are exempt: a 401 there is the expected answer to an
 * authenticated-only request, not an expiry. Without this guard a single ungated ambient query
 * evicts an anonymous visitor from a public page — which is what a stray `getUserUiSettings()`
 * did to every shared-dashboard link.
 */
function handleSessionExpired(): void {
	if (isAnonymousPath(window.location.pathname)) return;

	if (!isLoggingOut) {
		isLoggingOut = true;
		WebSocketManager.getInstance().disconnect();
		const hadSession = useAuthStore.getState().isAuthenticated;
		useAuthStore.getState().logout();
		window.location.href = hadSession ? '/login?expired=1' : '/login';
	}
}

/**
 * Fetch with automatic 401 handling: captures CSRF tokens, attempts token refresh
 * on 401 responses, and handles session expiry.
 */
async function fetchWithRefresh(
	url: string,
	init: RequestInit,
	shouldRetry = false,
	timeoutMs = DEFAULT_API_TIMEOUT_MS,
): Promise<Response> {
	const options: RequestInit = { ...init, credentials: 'include' };

	let res: Response;
	try {
		res = await fetchWithRetry(url, options, shouldRetry, timeoutMs);
	} catch (err) {
		if (err instanceof TypeError) {
			lazyToast.error('Network error - check your connection');
		}
		throw err;
	}

	// Capture CSRF token from any response that provides one
	const csrfToken = res.headers.get('X-CSRF-Token');
	if (csrfToken) {
		useAuthStore.getState().setCsrfToken(csrfToken);
	}

	if (res.status !== 401) return res;
	if (isCredentialCheck(url)) return res;

	const outcome = await deduplicateRefresh();
	if (outcome === 'ok') return retryWithFreshToken(url, options);
	if (outcome === 'rejected') handleSessionExpired();
	else if (url.endsWith(SESSION_CHECK)) {
		throw new ApiError("Couldn't check your session. Please try again.", 503);
	}
	// A transient failure leaves the session alone: answer the original 401 and let the next
	// request try again.
	return res;
}

export { fetchWithRefresh, resetLoggingOutGuard };
