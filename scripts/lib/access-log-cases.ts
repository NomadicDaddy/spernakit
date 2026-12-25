/**
 * The access log of the API, for scripts/test-dashboard-share-revoke.ts: one entry per request with
 * the status that was sent and the caller's request ID, and no secret from the address.
 */
import type { createApiApp } from '../../backend/src/create-api-app.ts';

import { logger } from '../../backend/src/utils/logger.ts';

type Assert = (condition: boolean, message: string) => void;

const LEVELS = ['error', 'info', 'warn'] as const;

/**
 * Adds the route that fails. Elysia takes no more routes after its first request, so call this before.
 *
 * @param app - The API
 */
export function addBrokenRoute(app: ReturnType<typeof createApiApp>): void {
	app.get('/access-log-broken', () => {
		throw new Error('the broken route failed');
	});
}

/**
 * @param app - The API, with the route of addBrokenRoute
 * @param shareToken - A live share token
 * @param assert - The calling gate's assertion
 */
export async function accessLog(
	app: ReturnType<typeof createApiApp>,
	shareToken: string,
	assert: Assert,
): Promise<void> {
	const written: Record<string, unknown>[] = [];
	const originals = LEVELS.map((level) => [level, logger[level]] as const);
	for (const [level] of originals) {
		logger[level] = (entry: unknown, message?: unknown) => {
			written.push({ ...(entry as object), level, message });
		};
	}
	try {
		const cases = [
			['ok', `/dashboards/shared/${shareToken}`, 200, 'info'],
			['refused', '/users', 401, 'warn'],
			['missing', '/no-such-route', 404, 'warn'],
			['broken', '/access-log-broken', 500, 'error'],
		] as const;
		for (const [name, path, status, level] of cases) {
			const response = await app.handle(
				new Request(`http://localhost/api/v1${path}?probe=query-secret`, {
					headers: { 'X-Request-ID': `access-${name}` },
				}),
			);
			await response.text();
			await Bun.sleep(20);
			const entries = written.filter(
				(entry) => entry.category === 'api' && entry.requestId === `access-${name}`,
			);
			assert(response.status === status, `${name}: answered ${String(response.status)}`);
			assert(entries.length === 1, `${name}: ${String(entries.length)} access entries`);
			assert(
				entries[0]?.status === status && entries[0].level === level,
				`${name}: the entry says ${JSON.stringify(entries[0])}`,
			);
			assert(typeof entries[0]?.duration === 'number', `${name}: the entry has no duration`);
		}
	} finally {
		for (const [level, original] of originals) logger[level] = original;
	}
	const text = JSON.stringify(written);
	assert(!text.includes(shareToken), 'the access log holds a share token');
	assert(!text.includes('query-secret'), 'the access log holds the query');
	assert(text.includes('/dashboards/shared/[token]'), 'a shared dashboard is not named as one');
}
