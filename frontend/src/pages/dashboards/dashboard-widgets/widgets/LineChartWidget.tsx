import { Area, AreaChart, CartesianGrid, Tooltip, XAxis, YAxis } from 'recharts';

import type { DashboardWidget } from '@/api/dashboards';

import { ChartTooltip } from '@/components/shared/charts/ChartTooltip';
import { useChartData } from '@/hooks/dashboards/useChartData';
import { useWidgetData } from '@/hooks/dashboards/useWidgetData';
import { useFormatters } from '@/hooks/useFormatters';
import {
	CHART_MARGIN,
	CHART_SERIES,
	metricUnit,
	XAXIS_PROPS,
	YAXIS_PROPS,
} from '@/lib/chartConstants';

import { ChartWrapper } from './ChartWrapper';
import { WidgetSkeleton } from './WidgetSkeleton';

export function LineChartWidget({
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

	const color = widget.metricType === 'cpu_usage' ? CHART_SERIES.cpu : CHART_SERIES.memory;
	const unit = metricUnit(widget.metricType);

	return (
		<ChartWrapper data={chartData} title={widget.title}>
			{({ height, width }) => (
				<AreaChart
					data={chartData}
					height={height}
					key={`area-chart-${widget.id}`}
					margin={CHART_MARGIN}
					width={width}>
					<defs>
						<linearGradient id={`wg-${widget.id}`} x1="0" x2="0" y1="0" y2="1">
							<stop offset="5%" stopColor={color} stopOpacity={0.3} />
							<stop offset="95%" stopColor={color} stopOpacity={0} />
						</linearGradient>
					</defs>
					<CartesianGrid className="stroke-border" opacity={0.3} strokeDasharray="3 3" />
					<XAxis {...XAXIS_PROPS} tickFormatter={formatTime} />
					<YAxis
						{...YAXIS_PROPS}
						domain={[0, 100]}
						tickFormatter={(v: number) => `${v}${unit}`}
					/>
					<Tooltip content={<ChartTooltip unit={unit} />} />
					<Area
						dataKey="value"
						dot={false}
						fill={`url(#wg-${widget.id})`}
						stroke={color}
						strokeWidth={2}
						type="monotone"
					/>
				</AreaChart>
			)}
		</ChartWrapper>
	);
}
