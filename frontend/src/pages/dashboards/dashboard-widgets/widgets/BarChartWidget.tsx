import { Bar, BarChart, CartesianGrid, Tooltip, XAxis, YAxis } from 'recharts';

import type { DashboardWidget } from '@/api/dashboards';

import { ChartTooltip } from '@/components/shared/charts/ChartTooltip';
import { useChartData } from '@/hooks/dashboards/useChartData';
import { useWidgetData } from '@/hooks/dashboards/useWidgetData';
import { useFormatters } from '@/hooks/useFormatters';
import {
	BAR_CURSOR,
	CHART_MARGIN,
	CHART_SERIES,
	metricUnit,
	XAXIS_PROPS,
	YAXIS_PROPS,
} from '@/lib/chartConstants';

import { ChartWrapper } from './ChartWrapper';
import { WidgetSkeleton } from './WidgetSkeleton';

const BAR_RADIUS: [number, number, number, number] = [2, 2, 0, 0];

export function BarChartWidget({
	allowPrivateData = true,
	widget,
}: {
	allowPrivateData?: boolean;
	widget: DashboardWidget;
}) {
	const { isLoading, metricsData } = useWidgetData(widget, { allowPrivateData });
	const chartData = useChartData(metricsData, widget.metricType);
	const { formatTime } = useFormatters();

	if (isLoading) return <WidgetSkeleton title={widget.title} />;

	const unit = metricUnit(widget.metricType);

	return (
		<ChartWrapper data={chartData} title={widget.title}>
			{({ height, width }) => (
				<BarChart
					data={chartData}
					height={height}
					key={`bar-chart-${widget.id}`}
					margin={CHART_MARGIN}
					width={width}>
					<CartesianGrid className="stroke-border" opacity={0.3} strokeDasharray="3 3" />
					<XAxis {...XAXIS_PROPS} tickFormatter={formatTime} />
					<YAxis {...YAXIS_PROPS} tickFormatter={(v: number) => `${v}${unit}`} />
					<Tooltip content={<ChartTooltip unit={unit} />} cursor={BAR_CURSOR} />
					<Bar dataKey="value" fill={CHART_SERIES.default} radius={BAR_RADIUS} />
				</BarChart>
			)}
		</ChartWrapper>
	);
}
