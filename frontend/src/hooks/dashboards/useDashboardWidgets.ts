import type { Layout } from 'react-grid-layout';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { toast } from 'sonner';
import { toWidgetTimeRange } from 'spernakit-shared';

import type { WidgetInput } from '@/api/dashboards';
import type { DashboardWidget, DashboardWithWidgets } from '@/api/dashboards';
import type { DataResponse } from '@/api/types';

import { updateDashboard } from '@/api/dashboards';

const DEFAULT_NEW_WIDGET: WidgetInput = {
	col: 0,
	height: 2,
	metricType: 'cpu_usage',
	row: 0,
	timeRange: '6h',
	title: '',
	widgetType: 'stat_card',
	width: 3,
};

function mapWidgetsToInput(
	widgets: DashboardWidget[],
	layoutMap?: Map<string, Layout[0]>,
): WidgetInput[] {
	return widgets.map((w) => {
		const layoutItem = layoutMap?.get(String(w.id));
		return {
			col: layoutItem?.x ?? w.col,
			height: layoutItem?.h ?? w.height,
			metricType: w.metricType,
			...(w.options ? { options: w.options } : {}),
			refreshInterval: w.refreshInterval,
			row: layoutItem?.y ?? w.row,
			timeRange: toWidgetTimeRange(w.timeRange),
			title: w.title,
			widgetType: w.widgetType,
			width: layoutItem?.w ?? w.width,
		};
	});
}

interface UseDashboardWidgetsOptions {
	dashboard: DashboardWithWidgets | undefined;
	dashboardId: number;
	dashboardName: string;
	layoutMap: Map<string, Layout[0]>;
	onAddWidgetSuccess?: () => void;
	onRenameSuccess?: () => void;
	onSaveSuccess: () => void;
}

export function useDashboardWidgets({
	dashboard,
	dashboardId,
	dashboardName,
	layoutMap,
	onAddWidgetSuccess,
	onRenameSuccess,
	onSaveSuccess,
}: UseDashboardWidgetsOptions) {
	const queryClient = useQueryClient();

	const [newWidget, setNewWidget] = useState<WidgetInput>(() => ({ ...DEFAULT_NEW_WIDGET }));

	const saveMutation = useMutation({
		mutationFn: (input: { name: string; widgets: WidgetInput[] }) =>
			updateDashboard(dashboardId, input),
		onSuccess: async (result) => {
			/*
			 * The next write rebuilds the whole widget set from this cache entry, so it takes the
			 * saved dashboard at once. Waiting for a refetch left a gap in which a second write sent
			 * the old widgets back. A read that started before the save is stopped for the same reason.
			 */
			const queryKey = ['dashboard', dashboardId];
			await queryClient.cancelQueries({ queryKey });
			queryClient.setQueryData<DataResponse<DashboardWithWidgets>>(queryKey, result);
			void queryClient.invalidateQueries({ queryKey: ['dashboards'] });
			toast.success('Dashboard saved');
			onSaveSuccess();
		},
	});

	const handleSave = () => {
		if (!dashboard) return;
		saveMutation.mutate({
			name: dashboardName,
			widgets: mapWidgetsToInput(dashboard.widgets, layoutMap),
		});
	};

	const handleAddWidget = () => {
		if (!dashboard || !newWidget.title.trim()) return;

		const existingWidgets = mapWidgetsToInput(dashboard.widgets, layoutMap);
		const maxRow = existingWidgets.reduce((max, w) => Math.max(max, w.row + w.height), 0);
		const widget: WidgetInput = {
			...newWidget,
			col: 0,
			row: maxRow,
			title: newWidget.title.trim(),
		};

		saveMutation.mutate(
			{
				name: dashboardName,
				widgets: [...existingWidgets, widget],
			},
			{
				onSuccess: () => {
					onAddWidgetSuccess?.();
					setNewWidget(() => ({ ...DEFAULT_NEW_WIDGET }));
				},
			},
		);
	};

	const handleRemoveWidget = (widgetId: number) => {
		if (!dashboard) return;
		// Every save gives all widgets new ids, so a question opened before one can name an old id.
		if (!dashboard.widgets.some((w) => w.id === widgetId)) {
			toast.error('The dashboard has changed. Nothing was removed; please try again.');
			return;
		}
		const filtered = dashboard.widgets.filter((w) => w.id !== widgetId);
		saveMutation.mutate({
			name: dashboardName,
			widgets: mapWidgetsToInput(filtered, layoutMap),
		});
	};

	/*
	 * The rename dialog no longer closes itself when Save is pressed, because closing on the way
	 * out of submit also cleared the field before the server had answered. Closing belongs here,
	 * where the rename is known to have succeeded.
	 */
	const handleRename = (name: string) => {
		if (!dashboard || !name.trim()) return;
		saveMutation.mutate(
			{
				name: name.trim(),
				widgets: mapWidgetsToInput(dashboard.widgets, layoutMap),
			},
			{ onSuccess: () => onRenameSuccess?.() },
		);
	};

	return {
		handleAddWidget,
		handleRemoveWidget,
		handleRename,
		handleSave,
		/** True while any write is on its way: save, add, remove and rename share one request. */
		isWriting: saveMutation.isPending,
		newWidget,
		setNewWidget,
	};
}
