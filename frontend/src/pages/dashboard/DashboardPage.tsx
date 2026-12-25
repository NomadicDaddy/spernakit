import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ShieldAlert } from 'lucide-react';
import { useEffect } from 'react';

import type { DashboardData, DataResponse } from '@/api/types';

import { apiClient, ApiError } from '@/api/client';
import { EmptyState } from '@/components/shared/EmptyState';
import { LoadFailed } from '@/components/shared/LoadFailed';
import { PageHeader } from '@/components/shared/PageHeader';
import { useMetricsHistory } from '@/hooks/settings/useHealthChecks';
import { useAuthorization } from '@/hooks/useAuthorization';
import { useUrlFilters } from '@/hooks/useUrlFilters';
import { useWorkspaceStore } from '@/stores/workspaceStore';
import { useWsStore } from '@/stores/wsStore';

import { ActiveAlerts } from './sections/ActiveAlerts';
import { CurrentMetrics } from './sections/CurrentMetrics';
import { HistoricalTrends } from './sections/HistoricalTrends';
import { RecentActivity } from './sections/RecentActivity';

/** WebSocket message for dashboard updates. It carries no user-specific fields. */
interface WsDashboardMessage {
	data: DashboardData;
	type: string;
}

const DASHBOARD_METRICS_HOURS = new Set([1, 12, 24, 6]);
const DEFAULT_METRICS_HOURS = 6;

/**
 * Custom hook for dashboard data with WebSocket real-time updates.
 * Fetches initial data via HTTP and receives updates via WebSocket.
 *
 * Current metrics belong to a workspace, or to the whole system for a SYSOP. Without either there is
 * nothing to fetch, and `hasDashboardScope` tells the page not to draw the cards.
 */
function useDashboardData(enabled: boolean, canUseGlobalScope: boolean) {
	const queryClient = useQueryClient();
	const activeWorkspaceId = useWorkspaceStore((s) => s.activeWorkspaceId);
	const subscribe = useWsStore((s) => s.subscribe);
	const unsubscribe = useWsStore((s) => s.unsubscribe);
	const hasDashboardScope = canUseGlobalScope || activeWorkspaceId !== null;

	useEffect(() => {
		if (!enabled || !hasDashboardScope) return;

		function handleWsMessage(message: unknown) {
			const wsMessage = message as WsDashboardMessage;
			if (wsMessage.type === 'dashboard-update' && wsMessage.data) {
				queryClient.setQueryData<DashboardData>(
					['system-dashboard', activeWorkspaceId],
					(oldData) => ({ ...oldData, ...wsMessage.data }),
				);
				void queryClient.invalidateQueries({ queryKey: ['metrics-history'] });
			}
		}

		subscribe('*', handleWsMessage);
		return () => {
			unsubscribe('*', handleWsMessage);
		};
	}, [enabled, hasDashboardScope, activeWorkspaceId, subscribe, unsubscribe, queryClient]);

	const query = useQuery({
		enabled: enabled && hasDashboardScope,
		meta: { showsOwnError: true },
		queryFn: async () => {
			const res = await apiClient.get<DataResponse<DashboardData>>('/system/dashboard');
			return res.data;
		},
		queryKey: ['system-dashboard', activeWorkspaceId],
		staleTime: Infinity,
		throwOnError: false,
	});

	return { ...query, hasDashboardScope };
}

function AccessRequired() {
	return (
		<EmptyState
			description="Dashboard metrics require elevated permissions. Contact an administrator for access."
			icon={ShieldAlert}
			title="Elevated access required"
		/>
	);
}

/** Stands in for the current metrics when their request failed; only a 403 is about access. */
function MetricsFailed({ error, onRetry }: { error: Error; onRetry: () => void }) {
	if (error instanceof ApiError && error.status === 403) return <AccessRequired />;
	return <LoadFailed onRetry={onRetry} what="the current metrics" />;
}

function DashboardPage() {
	const { hasMinRole, isSysop } = useAuthorization();
	const hasAccess = hasMinRole('OPERATOR');
	const isAdmin = hasMinRole('ADMIN');
	const canUseGlobalScope = isSysop();
	const { data, error, hasDashboardScope, isPending, refetch } = useDashboardData(
		hasAccess,
		canUseGlobalScope,
	);
	const { getFilter, setFilters } = useUrlFilters();
	const metricsHoursParam = Number(getFilter('metricsHours', String(DEFAULT_METRICS_HOURS)));
	const metricsHours = DASHBOARD_METRICS_HOURS.has(metricsHoursParam)
		? metricsHoursParam
		: DEFAULT_METRICS_HOURS;
	const handleMetricsHoursChange = (hours: number) => {
		setFilters(
			(params) => {
				if (hours === DEFAULT_METRICS_HOURS) {
					params.delete('metricsHours');
				} else {
					params.set('metricsHours', String(hours));
				}
			},
			{ replace: false },
		);
	};
	const { cpuData, memoryData, metricsFailed, metricsLoading, refetchMetrics } =
		useMetricsHistory(metricsHours, hasAccess, true);

	if (!hasAccess) {
		return (
			<div className="space-y-6 p-6">
				<PageHeader description="Overview of your application" title="Dashboard" />
				<AccessRequired />
			</div>
		);
	}

	return (
		<div className="space-y-6 p-6">
			<PageHeader description="Overview of your application" title="Dashboard" />

			{error && !data ? (
				<MetricsFailed error={error} onRetry={() => void refetch()} />
			) : (
				<CurrentMetrics
					cpuData={cpuData}
					data={data}
					hasScope={hasDashboardScope}
					isLoading={isPending}
					memoryData={memoryData}
					metricsHours={metricsHours}
				/>
			)}
			<HistoricalTrends
				cpuData={cpuData}
				memoryData={memoryData}
				metricsFailed={metricsFailed}
				metricsHours={metricsHours}
				metricsLoading={metricsLoading}
				onMetricsHoursChange={handleMetricsHoursChange}
				onRetry={() => void refetchMetrics()}
			/>
			{/*
			 * `grid-cols-1` below `lg` is required, not redundant. With no base column
			 * definition this grid had a single implicit `auto` track, and an `auto` track
			 * takes its automatic minimum from its content's min-content size — which a
			 * definite container width does NOT clamp. The track computed to 456.6px inside
			 * a 334px container and pushed `main` 136px past the viewport at 360px, the
			 * largest overflow on any surface. `minmax(0,1fr)` does the same job at `lg`:
			 * bare `1fr` is shorthand for `minmax(auto,1fr)` and carries the identical
			 * min-content floor.
			 */}
			{isAdmin && (
				<div className="grid grid-cols-1 gap-4 lg:grid-cols-[repeat(3,minmax(0,1fr))]">
					<RecentActivity
						canUseGlobalScope={canUseGlobalScope}
						className="min-w-0 lg:col-span-2"
					/>
					<ActiveAlerts className="min-w-0" />
				</div>
			)}
		</div>
	);
}

export { DashboardPage };
