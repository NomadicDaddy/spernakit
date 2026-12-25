import { Elysia } from 'elysia';

const REQUEST_ID_HEADER = 'X-Request-ID';
const SESSION_ID_HEADER = 'X-Session-ID';

/** Max length and allowed characters for client-supplied correlation IDs. */
const VALID_ID_PATTERN = /^[a-zA-Z0-9._-]{1,128}$/;

/**
 * Generate a new request ID using Bun's native crypto.randomUUID().
 *
 * @returns A new UUID v4 string
 */
function generateRequestId(): string {
	return crypto.randomUUID();
}

/** The ID of each request, for a hook that runs without the derived one, as on an unknown route. */
const requestIds = new WeakMap<Request, string>();

/**
 * The caller's request ID if it sent a valid one, otherwise a new one that stays the same for this
 * request.
 *
 * @param request - The incoming request
 * @returns The request ID
 */
function getRequestId(request: Request): string {
	const known = requestIds.get(request);
	if (known) return known;
	const sent = request.headers.get(REQUEST_ID_HEADER);
	const requestId = sent && VALID_ID_PATTERN.test(sent) ? sent : generateRequestId();
	requestIds.set(request, requestId);
	return requestId;
}

/**
 * Elysia plugin that extracts or generates request and session IDs for tracing.
 *
 * - Extracts X-Request-ID from incoming request headers if present
 * - Generates a new UUID v4 if not provided by client
 * - Extracts X-Session-ID from incoming request headers (frontend-generated, sessionStorage-persisted)
 * - Propagates requestId and sessionId via scoped derive for type-safe access by other plugins
 * - Echoes both headers back in response
 */
const requestIdPlugin = new Elysia({ name: 'requestId' })
	.derive({ as: 'scoped' }, ({ request }) => {
		const rawSessionId = request.headers.get(SESSION_ID_HEADER);
		const sessionId =
			rawSessionId && VALID_ID_PATTERN.test(rawSessionId) ? rawSessionId : undefined;

		return { requestId: getRequestId(request), sessionId };
	})
	.onAfterResponse(({ requestId, sessionId, set }) => {
		if (requestId) {
			set.headers[REQUEST_ID_HEADER] = requestId;
		}
		if (sessionId) {
			set.headers[SESSION_ID_HEADER] = sessionId;
		}
	});

export { getRequestId, requestIdPlugin };
