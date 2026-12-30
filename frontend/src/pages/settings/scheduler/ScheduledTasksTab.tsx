import { useQuery } from '@tanstack/react-query';
import { CalendarClock } from 'lucide-react';
import { useState } from 'react';

import type { TaskInfo } from '@/api/tasks';

import { getTaskHistory, listTasks } from '@/api/tasks';
import { DataTable } from '@/components/shared/data-table/DataTable';
import { LoadFailed } from '@/components/shared/LoadFailed';
import { SectionHeader } from '@/components/shared/SectionHeader';
import { TableSkeleton } from '@/components/shared/skeletons/TableSkeleton';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from '@/components/ui/table';
import { useFormatters } from '@/hooks/useFormatters';
import { getLoadFailure, LIST_SAYS_SO } from '@/lib/loadFailure';

import { useScheduledTaskColumns } from './useScheduledTaskColumns';

function ScheduledTasksTab() {
	const { formatDateTime, formatDuration } = useFormatters();
	const [selectedTask, setSelectedTask] = useState<null | string>(null);

	const { data, error, isLoading, refetch } = useQuery({
		meta: LIST_SAYS_SO,
		queryFn: listTasks,
		queryKey: ['tasks'],
	});

	const failure = getLoadFailure({ data, error, refetch });

	const {
		data: historyData,
		error: historyError,
		isLoading: historyLoading,
		refetch: refetchHistory,
	} = useQuery({
		enabled: selectedTask !== null,
		meta: LIST_SAYS_SO,
		queryFn: () => getTaskHistory(selectedTask!),
		queryKey: ['task-history', selectedTask],
	});

	const historyFailure = getLoadFailure({
		data: historyData,
		error: historyError,
		refetch: refetchHistory,
	});

	const columns = useScheduledTaskColumns({
		onViewHistory: (name) => setSelectedTask((current) => (current === name ? null : name)),
		openHistoryTask: selectedTask,
	});

	/*
	 * The history renders as the expanded row of the task it belongs to.
	 *
	 * It used to append a Card below the whole 13-row table with no scroll: activating it on row 1
	 * at 1440x1200 put the card's top at y=1055 in a 1144px viewport, so 89px of a 280px panel was
	 * on screen and not one history entry was visible — and the clicked row got no selected state,
	 * so after scrolling there was nothing tying the panel back to its task but the title string.
	 * `renderExpandedRow` is the app's own answer to that, already used by the audit log, and it
	 * marks the source row `data-state="selected"` for free.
	 */
	function renderHistory(task: TaskInfo) {
		if (task.name !== selectedTask) return null;

		return (
			<div className="border-t bg-muted/40 p-4">
				<p className="text-sm font-medium">Recent executions</p>
				<p className="text-xs text-muted-foreground">
					Internal name: <span className="font-mono">{task.name}</span>
				</p>
				<p className="mb-2 text-xs text-muted-foreground">
					For tasks that run at least once a minute, only the latest success and the most
					recent failures are kept.
				</p>
				{historyLoading ? (
					<Skeleton className="h-24 w-full" />
				) : historyFailure ? (
					<LoadFailed
						{...historyFailure}
						headingLevel="h3"
						variant="compact"
						what="the history of this task"
					/>
				) : historyData?.data && historyData.data.length > 0 ? (
					/*
					 * The shared table, not a stack of flex rows. Unaligned, `43ms`, `35ms` and
					 * `90ms` started at three different x positions from the timestamps sharing
					 * their line, and the error text had no reserved column at all.
					 */
					<div className="max-h-64 overflow-y-auto rounded-md border bg-card">
						<Table>
							<TableHeader>
								<TableRow>
									<TableHead>Status</TableHead>
									<TableHead className="text-right">Duration</TableHead>
									<TableHead>Error</TableHead>
									<TableHead className="text-right">Started</TableHead>
								</TableRow>
							</TableHeader>
							<TableBody>
								{historyData.data.map((entry) => (
									<TableRow key={entry.id}>
										<TableCell>
											<Badge
												variant={
													entry.status === 'completed'
														? 'success'
														: entry.status === 'running'
															? 'secondary'
															: 'destructive'
												}>
												<span className="capitalize">{entry.status}</span>
											</Badge>
										</TableCell>
										<TableCell className="text-right text-muted-foreground tabular-nums">
											{entry.durationMs !== null
												? formatDuration(entry.durationMs)
												: '—'}
										</TableCell>
										<TableCell className="min-w-52 wrap-anywhere whitespace-normal text-destructive">
											{entry.error ?? ''}
										</TableCell>
										<TableCell className="text-right text-muted-foreground">
											{formatDateTime(entry.startedAt)}
										</TableCell>
									</TableRow>
								))}
							</TableBody>
						</Table>
					</div>
				) : (
					<p className="text-sm text-muted-foreground">
						No execution history for this task.
					</p>
				)}
			</div>
		);
	}

	return (
		<div className="space-y-6">
			<SectionHeader
				description="View and manage background scheduled tasks."
				title="Scheduled Tasks"
			/>

			{/*
			 * Client-side pagination — the `pagination` prop is deliberately omitted. The task set
			 * is a fixed handful defined in the scheduler, not a growing table, so paging it on the
			 * server would add a round trip to sort a list that fits on one page.
			 */}
			{isLoading ? (
				<TableSkeleton />
			) : (
				<DataTable
					columns={columns}
					data={data?.data ?? []}
					empty={{
						description:
							'The scheduler defines its task set at startup; none is registered.',
						// The SectionHeader above the table owns the h2.
						headingLevel: 'h3',
						icon: CalendarClock,
						// No `isFiltered`: the search box is `searchColumn`, a filter the table owns.
						title: 'No scheduled tasks',
					}}
					failure={failure && { ...failure, what: 'the scheduled tasks' }}
					filterPlaceholder="Search tasks…"
					renderExpandedRow={renderHistory}
					searchColumn="name"
				/>
			)}
		</div>
	);
}

export { ScheduledTasksTab };
