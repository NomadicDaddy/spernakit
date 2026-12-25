import type { WebVitalSummary } from '@/api/health';

import { Badge } from '@/components/ui/badge';
import { Card, CardContent } from '@/components/ui/card';
import { useFormatters } from '@/hooks/useFormatters';

function vitalRatingBadgeVariant(
	rating: null | string,
): 'default' | 'destructive' | 'outline' | 'secondary' {
	if (!rating) return 'outline';
	if (rating === 'good') return 'default';
	if (rating === 'needs-improvement') return 'secondary';
	return 'destructive';
}

interface VitalCardProps {
	vital: WebVitalSummary;
}

export function VitalCard({ vital }: VitalCardProps) {
	const { formatDecimal, formatDuration } = useFormatters();

	/**
	 * CLS is a unitless layout-shift ratio; every other Core Web Vital is a duration.
	 * Suffixing all of them with "ms" rendered CLS as "0.05ms".
	 */
	function formatVital(value: null | number): string {
		if (value === null) return '-';
		return vital.name.toUpperCase() === 'CLS' ? formatDecimal(value) : formatDuration(value);
	}

	const ratingBadge = vital.latestRating ? (
		<Badge variant={vitalRatingBadgeVariant(vital.latestRating)}>{vital.latestRating}</Badge>
	) : null;

	return (
		<Card className="py-4">
			<CardContent className="flex flex-col gap-2 px-4">
				<div className="flex items-center justify-between">
					<p className="text-sm font-medium">{vital.name}</p>
					{ratingBadge}
				</div>
				<div className="space-y-1">
					<div className="flex items-center justify-between text-xs">
						<span className="text-muted-foreground">p75</span>
						<span className="font-medium tabular-nums">{formatVital(vital.p75)}</span>
					</div>
					<div className="flex items-center justify-between text-xs">
						<span className="text-muted-foreground">Latest</span>
						<span className="font-medium tabular-nums">
							{formatVital(vital.latest)}
						</span>
					</div>
					<div className="flex items-center justify-between text-xs">
						<span className="text-muted-foreground">Rating</span>
						<span className="font-medium">{vital.latestRating ?? '-'}</span>
					</div>
					<div className="flex items-center justify-between text-xs">
						<span className="text-muted-foreground">Threshold</span>
						<span className="font-medium tabular-nums">
							{formatVital(vital.threshold)}
						</span>
					</div>
					<div className="mt-1 flex items-center justify-between border-t pt-1 text-xs">
						<span className="text-muted-foreground">Sample Count</span>
						<span className="font-medium tabular-nums">{vital.sampleCount}</span>
					</div>
				</div>
			</CardContent>
		</Card>
	);
}
