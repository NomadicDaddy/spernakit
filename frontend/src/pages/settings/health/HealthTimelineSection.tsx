import { lazy, Suspense } from 'react';

import type { HealthHistoryEntry } from '@/api/health';
import type { LoadFailure } from '@/lib/loadFailure';

import { LoadFailed } from '@/components/shared/LoadFailed';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';

const HealthTimeline = lazy(() =>
	import('./HealthTimeline').then((m) => ({ default: m.HealthTimeline })),
);

interface HealthTimelineSectionProps {
	historyData: { history: HealthHistoryEntry[] } | undefined;
	historyFailure: LoadFailure | undefined;
	historyLoading: boolean;
}

export function HealthTimelineSection({
	historyData,
	historyFailure,
	historyLoading,
}: HealthTimelineSectionProps) {
	return (
		<Card>
			<CardHeader>
				<CardTitle as="h3">Health Check Timeline</CardTitle>
				<CardDescription>Visual timeline of recent health check results.</CardDescription>
			</CardHeader>
			<CardContent>
				{historyLoading ? (
					<Skeleton className="h-14 w-full" />
				) : historyFailure ? (
					<LoadFailed
						{...historyFailure}
						headingLevel="h4"
						variant="compact"
						what="the timeline"
					/>
				) : historyData?.history && historyData.history.length > 0 ? (
					<Suspense fallback={<Skeleton className="h-14 w-full" />}>
						<HealthTimeline history={historyData.history} />
					</Suspense>
				) : (
					<p className="text-sm text-muted-foreground">No timeline data available.</p>
				)}
			</CardContent>
		</Card>
	);
}
