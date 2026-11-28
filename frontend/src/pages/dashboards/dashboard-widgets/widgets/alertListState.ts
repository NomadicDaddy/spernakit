import type { HealthAlert } from '@/api/health';

/** What an Alert List widget shows, decided once so the component only draws it. */
type AlertListState =
	| { alerts: HealthAlert[]; kind: 'list' }
	| { kind: 'empty' }
	| { kind: 'error' }
	| { kind: 'loading' }
	| { kind: 'unavailable' };

interface AlertListInput {
	/** The alerts from the health-history response, when there is one. */
	alerts: HealthAlert[] | undefined;
	/** Private data is allowed in this view and the viewer is ADMIN or higher. */
	allowed: boolean;
	/** The TanStack Query status of the health-history query. */
	status: 'error' | 'pending' | 'success';
}

/**
 * Decide what an Alert List widget shows.
 *
 * Permission comes first, so a public shared view or a viewer below ADMIN never shows alert content,
 * even when another page has already filled the `['health-history']` cache. "No active alerts" is
 * only an answer from a successful response: a pending query, including one paused with no network,
 * is still loading, and a failed one says so rather than reporting all clear.
 *
 * @param input - The view's permission, the query status and the response's alerts.
 * @returns The state to render.
 */
function alertListState({ alerts, allowed, status }: AlertListInput): AlertListState {
	if (!allowed) return { kind: 'unavailable' };
	if (status === 'error') return { kind: 'error' };
	if (status === 'pending' || alerts === undefined) return { kind: 'loading' };
	const active = alerts.filter((alert) => alert.resolvedAt === null);
	return active.length === 0 ? { kind: 'empty' } : { alerts: active, kind: 'list' };
}

export { alertListState };
export type { AlertListState };
