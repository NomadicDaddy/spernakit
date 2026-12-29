import { lazyToast } from '@/lib/lazyToast';

import type { ErrorCode } from './types';

import { ApiError } from './apiError';

const ERROR_CODE_MESSAGES: Partial<Record<ErrorCode, string>> = {
	AUTH_ACCOUNT_DELETED: 'This account has been deleted.',
	AUTH_ACCOUNT_LOCKED: 'Account locked due to too many failed attempts.',
	AUTH_CURRENT_PASSWORD_INVALID: 'Current password is incorrect.',
	AUTH_INVALID_CREDENTIALS: 'Invalid username or password. Check your credentials and try again.',
	AUTH_MFA_INVALID_CODE: "That code didn't work. Try the current one from your app.",
	AUTH_PASSWORD_CHANGE_REQUIRED: 'Please change your default password before continuing.',
	AUTH_PASSWORD_EXPIRED: 'Your password has expired. Please reset your password.',
	AUTH_PERMISSION_DENIED:
		'You do not have permission. Contact an administrator if you believe this is an error.',
	AUTH_TOKEN_EXPIRED: 'Your session has expired. Please sign in again.',
	AUTH_TOKEN_REVOKED: 'Your session was invalidated. Please sign in again.',
	AUTH_WORKSPACE_ACCESS_DENIED: 'You do not have access to this workspace.',
	RATE_LOGIN_LIMIT_EXCEEDED: 'Too many login attempts. Please wait before trying again.',
	RESOURCE_ALREADY_EXISTS:
		'A resource with that identifier already exists. Use a different name or identifier.',
	RESOURCE_NOT_FOUND:
		'The requested resource was not found. It may have been deleted or the URL is incorrect.',
	SERVER_INTERNAL_ERROR: 'A server error occurred. Please try again later.',
};

/** Error codes whose backend message is safe to display verbatim to the user. */
const SAFE_MESSAGE_CODES = new Set<ErrorCode>([
	'AUTH_ACCOUNT_DELETED',
	'AUTH_ACCOUNT_LOCKED',
	'AUTH_CSRF_ORIGIN_REJECTED',
	'AUTH_CSRF_TOKEN_INVALID',
	'AUTH_INVALID_CREDENTIALS',
	'AUTH_PASSWORD_EXPIRED',
	'AUTH_RESET_TOKEN_INVALID',
	'AUTH_VERIFICATION_TOKEN_INVALID',
	'RATE_LOGIN_LIMIT_EXCEEDED',
	'SERVER_RESTORE_FAILED',
	'VALIDATION_WEAK_PASSWORD',
]);

/**
 * Codes whose refusal says what stands in the way and what to do first: a taken name, or an item
 * that others still use. Each route writes that sentence for the person who gets it.
 */
const REASON_CODES = new Set<ErrorCode>(['RESOURCE_ALREADY_EXISTS', 'RESOURCE_PROTECTED']);

/** The server's own reason for a refusal, or null when it gave none that reads as a sentence. */
function refusalReason(code: ErrorCode, message: string): null | string {
	const reason = message.trim();
	return REASON_CODES.has(code) && reason.includes(' ') ? reason : null;
}

/**
 * Get a user-safe error message from a caught error.
 * Shows the server's reason for a taken name or a protected item, uses error code mapping for
 * known codes, passes through safe messages,
 * and falls back to a generic message for unknown errors.
 *
 * @param err - Caught error value
 * @param fallback - Generic fallback message
 * @returns User-safe error message
 */
function getSafeErrorMessage(err: unknown, fallback: string): string {
	if (!(err instanceof Error)) return fallback;

	// Check for ApiError with typed code
	if ('code' in err) {
		const code = (err as { code?: ErrorCode }).code;
		if (code) {
			const mapped = refusalReason(code, err.message) ?? ERROR_CODE_MESSAGES[code];
			if (mapped) return mapped;
			if (SAFE_MESSAGE_CODES.has(code)) return err.message;
		}
	}

	return fallback;
}

const RATE_LIMIT_CODES: ErrorCode[] = ['RATE_API_LIMIT_EXCEEDED', 'RATE_LIMIT_EXCEEDED'];

export { getSafeErrorMessage };

/**
 * HTTP 400 is intentionally omitted here: what a refusal means depends on whether it answers a read
 * or a change. `showQueryErrorToast` and `showMutationErrorToast` below each say it in their words.
 */
const STATUS_MESSAGES = new Map<number, string>([
	[401, 'Session expired. Please sign in again.'],
	[403, 'You do not have permission to perform this action.'],
	[429, 'Too many requests. Please try again later.'],
]);

/** Guard to prevent duplicate toasts from concurrent 403 responses. */
let passwordChangeToastShown = false;

/** Reset the password-change toast guard (call on logout / password change). */
function resetPasswordChangeToast(): void {
	passwordChangeToastShown = false;
}

function rateLimitMessage(details?: Record<string, unknown>): string {
	const retryAfter = details?.retryAfter as number | undefined;
	return retryAfter
		? `Too many requests. Try again in ${retryAfter} seconds.`
		: 'Too many requests. Please try again later.';
}

/**
 * The toast text for a failed response, or nothing when this failure has no global message.
 *
 * Error codes take precedence over status codes, since a code names the specific thing that went
 * wrong and a status only names the category.
 */
function resolveToastMessage({ code, details, message, status }: ApiError): null | string {
	if (code) {
		const known = refusalReason(code, message) ?? ERROR_CODE_MESSAGES[code];
		if (known) return known;
		if (RATE_LIMIT_CODES.includes(code)) return rateLimitMessage(details);
	}

	const statusMessage = STATUS_MESSAGES.get(status);
	if (statusMessage) return statusMessage;
	if (status >= 500) return 'A server error occurred. Please try again later.';
	return null;
}

/**
 * Show appropriate toast message based on error code or status.
 * Error codes take precedence over status codes for more specific messages.
 *
 * @param fallback - What to say when neither has a message; without it, nothing is shown.
 */
function showErrorToast(error: ApiError, fallback?: string): void {
	if (error.code === 'AUTH_PASSWORD_CHANGE_REQUIRED') {
		if (!passwordChangeToastShown) {
			passwordChangeToastShown = true;
			lazyToast.error(ERROR_CODE_MESSAGES.AUTH_PASSWORD_CHANGE_REQUIRED ?? '');
		}
		return;
	}

	const message = resolveToastMessage(error) ?? fallback;
	if (message) lazyToast.error(message);
}

/**
 * What a refused GET says when nothing else will say anything.
 *
 * A page reaches a 400 on a read by sending what the address told it to send, so the values worth
 * naming are the ones in the address, if it has any. The message has to carry the explanation: the
 * page renders its normal empty state, which is deliberate, and that empty state cannot tell a
 * filter that matched nothing from a filter the server rejected.
 */
function refusedReadMessage(): string {
	return window.location.search
		? 'The server rejected this request. A filter or page setting in the address may no longer be valid; clear the filters and try again.'
		: 'The server rejected this request. Reload the page and try again.';
}

/** Whether the message for this failure tells more than a page that shows the failure itself. */
function namesCause({ code, status }: ApiError, pageNamesRefusal: boolean): boolean {
	if (status === 404 || status >= 500) return false;
	const isRefusal =
		status === 400 || (status === 403 && code !== 'AUTH_PASSWORD_CHANGE_REQUIRED');
	return !(isRefusal && pageNamesRefusal);
}

/**
 * Show the toast for a failed query, which has no form behind it that could explain a 400.
 *
 * @param pageSaysSo - The page shows the failure and what to do about it, so only a message that
 *   names a cause, such as an expired session, adds anything. A 404 or a server error names none.
 * @param pageNamesRefusal - The page also says when access is missing or a filter was refused. That
 *   a password has to be changed first is still announced: no page says so.
 */
function showQueryErrorToast(
	error: ApiError,
	pageSaysSo: boolean,
	pageNamesRefusal: boolean,
): void {
	if (pageSaysSo && !namesCause(error, pageNamesRefusal)) return;
	const needsRefusal = error.status === 400 && !pageSaysSo;
	showErrorToast(error, needsRefusal ? refusedReadMessage() : undefined);
}

/**
 * Show the toast for a failed change. It always says something, because a change that fails without
 * a word reads as one that worked.
 *
 * Any error that is not an `ApiError` came without an answer, so whether the server carried out the
 * change is not known.
 */
function showMutationErrorToast(error: Error): void {
	if (error instanceof ApiError) {
		showErrorToast(
			error,
			'The server refused this change, so nothing was saved. Check your changes and try again.',
		);
	} else {
		lazyToast.error(
			"The server didn't answer, so your change may not have been saved. Check your connection and try again.",
		);
	}
}

export { resetPasswordChangeToast, showMutationErrorToast, showQueryErrorToast };
