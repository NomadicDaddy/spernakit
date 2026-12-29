import { MutationCache, type Query, QueryCache, QueryClient } from '@tanstack/react-query';

import { ApiError } from '@/api/apiError';
import { showMutationErrorToast, showQueryErrorToast } from '@/api/errorHandling';
import { holdsRows } from '@/lib/loadFailure';
import {
	type FailedResponse,
	shouldRetryFailedQuery,
	shouldThrowFailedQuery,
} from '@/lib/queryErrorPolicy';

/**
 * Read the status and code out of a caught error, or nothing if it did not come from the API.
 *
 * A failure that is not an `ApiError` never reached the server: a network drop, a parse fault, a
 * bug in the query function. None of the policy rules in `queryErrorPolicy.ts` have anything to say
 * about those, so they keep the default treatment of retrying and then throwing.
 */
function asFailedResponse(error: Error): FailedResponse | null {
	if (!(error instanceof ApiError)) return null;
	return { code: error.code, status: error.status };
}

function shouldRetryQuery(failureCount: number, error: Error): boolean {
	const failure = asFailedResponse(error);
	if (!failure) return failureCount < 3;
	return shouldRetryFailedQuery(failureCount, failure);
}

function shouldThrowOnError(error: Error): boolean {
	const failure = asFailedResponse(error);
	if (!failure) return true;
	return shouldThrowFailedQuery(failure);
}

/**
 * Whether any place that is waiting for this query shows its failure. Several can wait for one
 * query: the workspace switcher asks for the list that the Workspaces page shows. A place that is
 * switched off waits for nothing and shows nothing. The query's own `meta` is that of whoever asked
 * last, perhaps from a page that is gone, so it counts only where no place is waiting.
 */
function isSaidOnPage(
	query: Query<unknown, unknown>,
	what: 'showsOwnError' | 'showsOwnRefusal',
): boolean {
	const waiting = query.observers.filter(({ options: { enabled } }) => {
		return (typeof enabled === 'function' ? enabled(query) : enabled) !== false;
	});
	if (waiting.length === 0) return query.meta?.[what] === true;
	return waiting.some(({ options }) => options.meta?.[what] === true);
}

/**
 * Global QueryClient with optimized defaults for caching and deduplication.
 *
 * - staleTime: Data is fresh for 5 minutes (reduces refetches)
 * - gcTime: Cached data retained for 10 minutes after becoming unused
 * - retry / throwOnError: decided by `queryErrorPolicy.ts`
 * - mutations never retry at the TanStack level — POSTs are not idempotent and
 *   the fetch layer already handles GET-only 5xx retry
 * - refetchOnWindowFocus: Disabled to prevent unnecessary network traffic
 * - Global error toasts fire from the caches (once per failure, after retries);
 *   mutations with their own onError handler, or with `meta: { showsOwnError: true }`, say it
 *   themselves
 * - a query with `meta: { showsOwnError: true }` has a page that says so while it has no data; only
 *   a message that names a cause, such as an expired session, is then added. With
 *   `showsOwnRefusal: true` the page also says when access is missing (`lib/loadFailure.ts`)
 *
 * TanStack Query automatically deduplicates in-flight requests with the same query key.
 */
const queryClient = new QueryClient({
	defaultOptions: {
		mutations: {
			retry: 0,
		},
		queries: {
			gcTime: 10 * 60 * 1000, // 10 minutes cache retention
			refetchOnWindowFocus: false,
			retry: shouldRetryQuery,
			retryDelay: (attemptIndex) => Math.min(1000 * 2 ** attemptIndex, 30_000),
			staleTime: 5 * 60 * 1000, // 5 minutes before data is considered stale
			throwOnError: shouldThrowOnError,
		},
	},
	mutationCache: new MutationCache({
		onError: (error, _variables, _context, mutation) => {
			// Mutations with a local onError handler own their user-facing messaging, and so do
			// those whose page or dialog shows the error itself.
			if (mutation.options.onError || mutation.options.meta?.showsOwnError) return;
			showMutationErrorToast(error);
		},
	}),
	queryCache: new QueryCache({
		onError: (error, query) => {
			if (!(error instanceof ApiError)) return;
			const says = (what: 'showsOwnError' | 'showsOwnRefusal') => isSaidOnPage(query, what);
			const isList = says('showsOwnRefusal');
			const hasContent = isList
				? holdsRows(query.state.data)
				: query.state.data !== undefined;
			showQueryErrorToast(error, says('showsOwnError') && !hasContent, isList);
		},
	}),
});

export { queryClient };
