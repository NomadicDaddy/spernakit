import { useFormatters } from '@/hooks/useFormatters';

const numFmt1 = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });

interface ChartTooltipProps {
	active?: boolean;
	label?: string;
	payload?: { value: number }[];
	/** Unit written after the value, as on the chart's axis. */
	unit?: string;
}

/** Tooltip of a time-series chart: the point's date and time, and its value with the unit. */
function ChartTooltip({ active, label, payload, unit }: ChartTooltipProps) {
	const { formatDateTime } = useFormatters();
	const firstEntry = payload?.[0];
	if (!active || !firstEntry || !label) return null;

	return (
		<div className="rounded-md border bg-popover px-3 py-2 text-sm text-popover-foreground shadow-md">
			<p className="text-xs text-muted-foreground">{formatDateTime(label)}</p>
			<p className="font-medium tabular-nums">
				{numFmt1.format(firstEntry.value)}
				{unit}
			</p>
		</div>
	);
}

export { ChartTooltip };
