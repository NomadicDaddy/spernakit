import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, OctagonAlert } from 'lucide-react';

import type { DashboardWidget } from '@/api/dashboards';
import type { HealthAlert } from '@/api/health';
import type { DataResponse } from '@/api/types';

import { getHealthHistory } from '@/api/health';
import { useAuthorization } from '@/hooks/useAuthorization';
import { cn } from '@/lib/utils';

import { alertListState, type AlertListState } from './alertListState';
import { WidgetFrame } from './WidgetFrame';
import { WidgetSkeleton } from './WidgetSkeleton';

const SEVERITY_LABEL: Record<HealthAlert['severity'], string> = {
	critical: 'Critical',
	warn: 'Warning',
};

/**
 * One unresolved alert: its severity, check type and message.
 *
 * @param props - The alert to show.
 */
function AlertRow({ alert }: { alert: HealthAlert }) {
	const critical = alert.severity === 'critical';
	const Icon = critical ? OctagonAlert : AlertTriangle;
	return (
		<li className="flex items-start gap-2 rounded-md border p-2">
			<Icon
				aria-hidden="true"
				className={cn(
					'mt-0.5 size-4 shrink-0',
					critical ? 'text-destructive' : 'text-warning',
				)}
			/>
			<div className="min-w-0 flex-1">
				<p className="truncate text-sm font-medium">{alert.message}</p>
				<p className="truncate text-xs text-muted-foreground">
					{SEVERITY_LABEL[alert.severity]} · {alert.checkType}
				</p>
			</div>
		</li>
	);
}

/**
 * Draw a settled Alert List state. Loading is drawn by the caller as the shared widget skeleton.
 *
 * @param props - The state to draw.
 */
function AlertListBody({ state }: { state: Exclude<AlertListState, { kind: 'loading' }> }) {
	switch (state.kind) {
		case 'empty':
			return <Message text="No active alerts" />;
		case 'error':
			return <Message text="Couldn't load alerts" />;
		case 'list':
			return (
				<ul className="min-h-0 space-y-2 self-stretch overflow-y-auto">
					{state.alerts.map((alert) => (
						<AlertRow alert={alert} key={alert.id} />
					))}
				</ul>
			);
		case 'unavailable':
			return <Message text="Alerts are not shown in this view" />;
	}
}

function Message({ text }: { text: string }) {
	return (
		<div className="flex flex-1 items-center justify-center text-sm text-muted-foreground">
			{text}
		</div>
	);
}

/**
 * The Alert List dashboard widget: the unresolved health alerts, for an ADMIN in a private view.
 *
 * It reads the same ADMIN-only `['health-history']` query the /dashboard Active alerts card uses.
 * The one permission predicate gates both the request and what is drawn, so a public shared link or
 * a viewer below ADMIN shows that alerts are unavailable here, even with that cache already warm.
 * `throwOnError: false` keeps a failed request in the widget rather than the page's error boundary.
 *
 * @param props - The saved widget, and whether this view may show private data.
 */
export function AlertListWidget({
	allowPrivateData = true,
	widget,
}: {
	allowPrivateData?: boolean;
	widget: DashboardWidget;
}) {
	const { isAdmin } = useAuthorization();
	const allowed = allowPrivateData && isAdmin();
	const { data, status } = useQuery<DataResponse<{ alerts: HealthAlert[] }>>({
		enabled: allowed,
		queryFn: getHealthHistory,
		queryKey: ['health-history'],
		staleTime: 30_000,
		throwOnError: false,
	});
	const state = alertListState({ alerts: data?.data.alerts, allowed, status });

	if (state.kind === 'loading') return <WidgetSkeleton title={widget.title} />;

	return (
		<WidgetFrame
			icon={<AlertTriangle aria-hidden="true" className="size-4 text-muted-foreground" />}
			title={widget.title}>
			<AlertListBody state={state} />
		</WidgetFrame>
	);
}
