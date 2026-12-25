import { Elysia } from 'elysia';

import { incrementRequestCount } from '../services/metricsService.ts';
import { logApi } from '../utils/logger.ts';
import { getRequestId, requestIdPlugin } from './requestId.ts';

/**
 * Per-request start times keyed by the Request object (same pattern as clientIp).
 * Global app state would be overwritten by concurrent requests, corrupting durations.
 */
const requestStartTimes = new WeakMap<Request, number>();

/** Path segments that open something by themselves: the token of a shared dashboard. */
const SECRET_SEGMENT = /(\/dashboards\/shared\/)[^/]+/;

/** The path without its query and without a token in it. */
function loggedPath(url: string): string {
	return new URL(url).pathname.replace(SECRET_SEGMENT, '$1[token]');
}

/** The status that was sent: a handler that returns a Response of its own sets it there. */
function sentStatus(response: unknown, setStatus: number | string | undefined): number {
	if (response instanceof Response) return response.status;
	return typeof setStatus === 'number' ? setStatus : 200;
}

/**
 * Writes one access record per request, whether it succeeded, was refused or failed. What went wrong
 * is logged by the error handler in create-api-app.ts, under the same request ID.
 *
 * The hook is scoped so that it reaches the routes of the app that uses this plugin; without that,
 * Elysia keeps it to the routes of the plugin, which has none.
 */
const loggerPlugin = new Elysia({ name: 'logger' })
	.use(requestIdPlugin)
	.onRequest(({ request }) => {
		requestStartTimes.set(request, Date.now());
		incrementRequestCount();
	})
	.onAfterResponse({ as: 'scoped' }, ({ request, responseValue, sessionId, set }) => {
		const path = loggedPath(request.url);
		const start = requestStartTimes.get(request);
		const duration = start === undefined ? undefined : Date.now() - start;
		const status = sentStatus(responseValue, set.status);
		const level = status >= 500 ? 'error' : status >= 400 ? 'warn' : 'info';

		logApi(level, `${request.method} ${path}`, {
			duration,
			method: request.method,
			path,
			requestId: getRequestId(request),
			sessionId,
			status,
		});
	});

export { loggerPlugin };
