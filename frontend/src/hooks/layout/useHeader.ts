import { useQuery } from '@tanstack/react-query';

import type { Notification, PaginatedResponse } from '@/api/types';

import {
	listNotifications,
	notificationKeys,
	RECENT_NOTIFICATIONS_LIMIT,
} from '@/api/notifications';
import { retryNotificationQuery, useUnreadCount } from '@/hooks/notifications/useUnreadCount';
import { LIST_SAYS_SO } from '@/lib/loadFailure';
import { useAuthStore } from '@/stores/authStore';
import { useWorkspaceStore } from '@/stores/workspaceStore';

/**
 * Hook for header notification state.
 * Notification cache updates are handled by useNotificationSocket (single source of truth).
 * This hook only reads from the TanStack Query cache.
 */
export function useHeader() {
	const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
	const isSessionVerified = useAuthStore((s) => s.isSessionVerified);
	const activeWorkspaceId = useWorkspaceStore((s) => s.activeWorkspaceId);
	const canLoadNotifications = isAuthenticated && isSessionVerified && activeWorkspaceId !== null;

	const { count: unreadCount } = useUnreadCount(canLoadNotifications);

	// Initial fetch only (no polling) — WebSocket handles real-time updates.
	const { data: recentData, isError } = useQuery<PaginatedResponse<Notification>>({
		enabled: canLoadNotifications,
		meta: LIST_SAYS_SO,
		queryFn: () => listNotifications({ limit: String(RECENT_NOTIFICATIONS_LIMIT), page: '1' }),
		queryKey: notificationKeys.recent(activeWorkspaceId),
		retry: retryNotificationQuery,
		staleTime: Infinity, // Data is updated via WebSocket, not refetching
		throwOnError: false,
	});

	return {
		recentFailed: isError && !recentData,
		recentNotifications: recentData,
		unreadCount: unreadCount ?? 0,
	};
}
