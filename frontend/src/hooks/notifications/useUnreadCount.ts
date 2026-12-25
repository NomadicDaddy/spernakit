import { useQuery } from '@tanstack/react-query';

import { ApiError } from '@/api/apiError';
import { getUnreadCount, notificationKeys } from '@/api/notifications';
import { useWorkspaceStore } from '@/stores/workspaceStore';

/**
 * Retry strategy for the bell's queries and the unread count.
 *
 * Auth errors (401/403) are already handled transparently by fetchWithRefresh
 * (token refresh + automatic retry). If an auth error still reaches TanStack Query
 * it means the session is truly expired and the user is being redirected to login —
 * retrying would only produce wasted requests. All other transient errors (5xx,
 * network) get one retry so the bell recovers without a full page reload.
 */
function retryNotificationQuery(failureCount: number, error: Error): boolean {
	if (error instanceof ApiError && (error.status === 401 || error.status === 403)) {
		return false;
	}
	return failureCount < 1;
}

/**
 * The unread count of the active workspace, one cache entry for every place that shows it.
 *
 * Fetched once and not polled: useNotificationSocket raises it when a notification arrives, and the
 * read and delete mutations invalidate it. `count` is undefined until the first answer.
 */
function useUnreadCount(enabled: boolean): { count: number | undefined; isPending: boolean } {
	const activeWorkspaceId = useWorkspaceStore((s) => s.activeWorkspaceId);
	const { data, isPending } = useQuery({
		enabled,
		queryFn: getUnreadCount,
		queryKey: notificationKeys.unreadCount(activeWorkspaceId),
		retry: retryNotificationQuery,
		staleTime: Infinity, // Data is updated via WebSocket, not refetching
		throwOnError: false,
	});
	return { count: data?.data.count, isPending };
}

export { retryNotificationQuery, useUnreadCount };
