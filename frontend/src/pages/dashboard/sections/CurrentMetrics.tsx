import { useQuery } from '@tanstack/react-query';
import { Building2 } from 'lucide-react';

import type { DashboardData } from '@/api/types';

import { listWorkspaces } from '@/api/workspaces';
import { EmptyState } from '@/components/shared/EmptyState';
import { useUnreadCount } from '@/hooks/notifications/useUnreadCount';

import { MetricsSummary } from './MetricsSummary';
import { SystemMetrics } from './SystemMetrics';

type TimeSeries = { timestamp: string; value: null | number }[];

interface CurrentMetricsProps {
	cpuData: TimeSeries;
	data: DashboardData | undefined;
	/** Whether there is a workspace, or the whole system for a SYSOP, that the numbers belong to. */
	hasScope: boolean;
	isLoading: boolean;
	memoryData: TimeSeries;
	metricsHours: number;
}

/**
 * The cards with current numbers, or what stands in for them when they have nothing to count.
 *
 * With no active workspace, the switcher selects one as soon as the list has loaded. So only a list
 * that is empty or failed to load means that there is nothing to show; until then the cards load.
 */
function CurrentMetrics({
	cpuData,
	data,
	hasScope,
	isLoading,
	memoryData,
	metricsHours,
}: CurrentMetricsProps) {
	const unread = useUnreadCount(hasScope);
	const { data: workspaces, isPending } = useQuery({
		enabled: !hasScope,
		queryFn: listWorkspaces,
		queryKey: ['workspaces'],
		throwOnError: false,
	});

	if (!hasScope && !isPending && !workspaces?.data.length) {
		return (
			<EmptyState
				description="Current metrics belong to a workspace. Choose one in the workspace switcher, or ask an administrator to add you to one."
				icon={Building2}
				title="No active workspace"
			/>
		);
	}

	return (
		<>
			<MetricsSummary
				data={data}
				isLoading={isLoading}
				isUnreadLoading={unread.isPending}
				unreadCount={unread.count}
			/>
			<SystemMetrics
				cpuData={cpuData}
				data={data}
				isLoading={isLoading}
				memoryData={memoryData}
				metricsHours={metricsHours}
			/>
		</>
	);
}

export { CurrentMetrics };
