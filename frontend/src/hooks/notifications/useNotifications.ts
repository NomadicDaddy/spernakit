import {
	keepPreviousData,
	type QueryClient,
	type QueryKey,
	useMutation,
	useQuery,
	useQueryClient,
} from '@tanstack/react-query';
import { toast } from 'sonner';

import type { NotificationRetentionPolicy } from '@/api/notifications';
import type {
	DataResponse,
	Notification,
	NotificationStatistics,
	NotificationType,
	PaginatedResponse,
	SuccessResponse,
} from '@/api/types';

import { showMutationErrorToast } from '@/api/errorHandling';
import {
	bulkDeleteNotifications,
	deleteNotification,
	getNotificationRetentionPolicy,
	getNotificationStatistics,
	listNotifications,
	markAllNotificationsAsRead,
	markNotificationAsRead,
	notificationKeys,
} from '@/api/notifications';
import { getLoadFailure, LIST_SAYS_SO } from '@/lib/loadFailure';
import { STALE_TIME_SHORT } from '@/lib/queryConfig';
import { useWorkspaceStore } from '@/stores/workspaceStore';

export type ReadFilter = 'all' | 'read' | 'unread';
export type TypeFilter = 'all' | NotificationType;

/**
 * Fetch the effective notification retention policy (ADMIN+ endpoint).
 * Pass `enabled: false` for non-admin viewers so the query never fires a 403.
 */
export function useNotificationRetentionPolicy(enabled = true) {
	return useQuery<DataResponse<NotificationRetentionPolicy>>({
		enabled,
		queryFn: getNotificationRetentionPolicy,
		queryKey: ['notification-retention-policy'],
		staleTime: 5 * 60 * 1000,
	});
}

/** The totals of the active workspace, for a page that shows `statsFailed` itself. */
export function useNotificationStatistics() {
	const activeWorkspaceId = useWorkspaceStore((s) => s.activeWorkspaceId);
	const { data, isError, isLoading, refetch } = useQuery<DataResponse<NotificationStatistics>>({
		enabled: activeWorkspaceId !== null,
		meta: { showsOwnError: true },
		queryFn: getNotificationStatistics,
		queryKey: notificationKeys.statistics(activeWorkspaceId),
		staleTime: STALE_TIME_SHORT,
		throwOnError: false,
	});
	return {
		refetchStats: refetch,
		stats: data?.data,
		statsFailed: isError && !data,
		statsLoading: isLoading,
	};
}

interface MutationContext {
	previousData: PaginatedResponse<Notification> | undefined;
}

interface UseNotificationsOptions {
	limit: number;
	page: number;
	readFilter: ReadFilter;
	/** Column id the API orders by; it owns the allowlist and falls back on anything else. */
	sortBy: string;
	/** `asc`, or descending for anything else. */
	sortDir: string;
	typeFilter: TypeFilter;
}

function buildOptimisticCallbacks<TVariable>(
	queryClient: QueryClient,
	queryKey: QueryKey,
	workspaceId: null | number,
	transform: (
		old: PaginatedResponse<Notification>,
		variable: TVariable,
	) => PaginatedResponse<Notification>,
) {
	return {
		onError: (error: Error, _variable: TVariable, context: MutationContext | undefined) => {
			if (context?.previousData) {
				queryClient.setQueryData(queryKey, context.previousData);
			}
			showMutationErrorToast(error);
		},
		onMutate: async (variable: TVariable): Promise<MutationContext> => {
			await queryClient.cancelQueries({ queryKey });
			const previousData =
				queryClient.getQueryData<PaginatedResponse<Notification>>(queryKey);
			queryClient.setQueryData<PaginatedResponse<Notification>>(queryKey, (old) =>
				old ? transform(old, variable) : old,
			);
			return { previousData };
		},
		onSettled: () => {
			void queryClient.invalidateQueries({
				queryKey: notificationKeys.statistics(workspaceId),
			});
			void queryClient.invalidateQueries({
				queryKey: notificationKeys.unreadCount(workspaceId),
			});
			void queryClient.invalidateQueries({ queryKey });
		},
	};
}

export function useNotifications({
	limit,
	page,
	readFilter,
	sortBy,
	sortDir,
	typeFilter,
}: UseNotificationsOptions) {
	const queryClient = useQueryClient();
	const activeWorkspaceId = useWorkspaceStore((s) => s.activeWorkspaceId);

	const params = {
		limit: String(limit),
		page: String(page),
		sortBy,
		sortDir,
		...(readFilter !== 'all' ? { readStatus: readFilter } : {}),
		...(typeFilter !== 'all' ? { type: typeFilter } : {}),
	};
	const queryKey = notificationKeys.list(activeWorkspaceId, params);

	const { data, error, isLoading, refetch } = useQuery<PaginatedResponse<Notification>>({
		enabled: activeWorkspaceId !== null,
		meta: LIST_SAYS_SO,
		// Every filter and pagination value is in the key, so without this each change
		// empties `data` and swaps the table for a skeleton, unmounting it and discarding
		// the row selection that drives the header's bulk delete.
		placeholderData: keepPreviousData,
		queryFn: () => listNotifications(params),
		queryKey,
		// The page says that the list could not be loaded, and keeps its filters.
		throwOnError: false,
	});

	const markReadMutation = useMutation<SuccessResponse, Error, number, MutationContext>({
		mutationFn: markNotificationAsRead,
		...buildOptimisticCallbacks<number>(
			queryClient,
			queryKey,
			activeWorkspaceId,
			(old, id) => ({
				...old,
				data: old.data.map((n) =>
					n.id === id ? { ...n, readAt: new Date().toISOString() } : n,
				),
			}),
		),
		onSuccess: () => {
			toast.success('Notification marked as read');
		},
	});

	const markAllReadMutation = useMutation({
		mutationFn: markAllNotificationsAsRead,
		onSuccess: (response) => {
			void queryClient.invalidateQueries({
				queryKey: notificationKeys.statistics(activeWorkspaceId),
			});
			void queryClient.invalidateQueries({
				queryKey: notificationKeys.recent(activeWorkspaceId),
			});
			void queryClient.invalidateQueries({
				queryKey: notificationKeys.unreadCount(activeWorkspaceId),
			});
			void queryClient.invalidateQueries({ queryKey });
			toast.success(`Marked ${response.data.count} notifications as read`);
		},
	});

	const deleteMutation = useMutation<SuccessResponse, Error, number, MutationContext>({
		mutationFn: deleteNotification,
		...buildOptimisticCallbacks<number>(
			queryClient,
			queryKey,
			activeWorkspaceId,
			(old, id) => ({
				...old,
				data: old.data.filter((n) => n.id !== id),
				total: old.total - 1,
			}),
		),
		onSuccess: () => {
			toast.success('Notification deleted');
		},
	});

	const bulkDeleteMutation = useMutation<
		DataResponse<{ count: number }>,
		Error,
		number[],
		MutationContext
	>({
		mutationFn: bulkDeleteNotifications,
		...buildOptimisticCallbacks<number[]>(
			queryClient,
			queryKey,
			activeWorkspaceId,
			(old, ids) => {
				const idSet = new Set(ids);
				return {
					...old,
					data: old.data.filter((n) => !idSet.has(n.id)),
					total: old.total - ids.length,
				};
			},
		),
		onSettled: () => {
			void queryClient.invalidateQueries({
				queryKey: notificationKeys.statistics(activeWorkspaceId),
			});
			void queryClient.invalidateQueries({
				queryKey: notificationKeys.unreadCount(activeWorkspaceId),
			});
			void queryClient.invalidateQueries({
				queryKey: notificationKeys.recent(activeWorkspaceId),
			});
			void queryClient.invalidateQueries({ queryKey });
		},
		onSuccess: (response) => {
			toast.success(`Deleted ${response.data.count} notifications`);
		},
	});

	return {
		bulkDeleteMutation,
		data,
		deleteMutation,
		failure: getLoadFailure({ data, error, refetch }),
		isLoading,
		markAllReadMutation,
		markReadMutation,
		refetch,
	};
}
