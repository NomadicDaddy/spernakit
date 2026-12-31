import { useMutation, useQueryClient } from '@tanstack/react-query';
import { History, MoreHorizontal, Play } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';

import type { TaskInfo } from '@/api/tasks';

import { triggerTask } from '@/api/tasks';
import { ConfirmAlertDialog } from '@/components/shared/ConfirmAlertDialog';
import { Spinner } from '@/components/shared/Spinner';
import { Button } from '@/components/ui/button';
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Switch } from '@/components/ui/switch';
import { useFormatters } from '@/hooks/useFormatters';
import { intervalInWords } from '@/lib/taskInterval';

import { useTaskUpdate } from './useTaskUpdate';

/**
 * The interactive cells of the scheduled-tasks table.
 *
 * These were one `TaskRow` component that rendered a whole `<TableRow>` by hand. Moving the list
 * onto the shared `DataTable` means the table owns the row, so each piece of behaviour that used
 * to live in that row becomes the cell renderer of its own column.
 */

function TaskEnabledCell({ task }: { task: TaskInfo }) {
	const updateMutation = useTaskUpdate(task);

	return (
		<Switch
			aria-label={task.title}
			checked={task.enabled}
			disabled={updateMutation.isPending}
			onCheckedChange={(checked) => updateMutation.mutate({ enabled: checked })}
		/>
	);
}

function TaskActionsCell({
	isHistoryOpen,
	onViewHistory,
	task,
}: {
	/** True when this row's history panel is the one open, so the menu can offer to close it. */
	isHistoryOpen: boolean;
	onViewHistory: (name: string) => void;
	task: TaskInfo;
}) {
	const queryClient = useQueryClient();
	const { formatDuration } = useFormatters();
	const [confirmRun, setConfirmRun] = useState(false);
	const { title } = task;

	const triggerMutation = useMutation({
		mutationFn: () => triggerTask(task.name),
		// Also after a refusal: the row may still show the state from before the run in progress.
		onSettled: () => void queryClient.invalidateQueries({ queryKey: ['tasks'] }),
		onSuccess: (response) => {
			if (response.data.error) {
				toast.error(`“${title}” failed: ${response.data.error}`);
			} else {
				toast.success(
					`“${title}” completed in ${formatDuration(response.data.durationMs)}`,
				);
			}
		},
	});

	return (
		// `relative` keeps the hidden status text inside the table's scroller. Without it, that text
		// widens the card around the scroller, and a script can push the whole card sideways.
		<div className="relative">
			{/*
			 * The row-action idiom /settings/users established: one `MoreHorizontal` trigger over
			 * labelled items. These were two unlabelled 36px ghost glyphs, which put "fire a
			 * background job now" one click from a bare triangle with no label and no confirmation,
			 * while the far safer "Edit user" sat behind a menu two surfaces away.
			 */}
			<DropdownMenu>
				<DropdownMenuTrigger asChild>
					<Button aria-label={`Actions for ${title}`} size="icon" variant="ghost">
						{triggerMutation.isPending ? (
							<Spinner />
						) : (
							<MoreHorizontal aria-hidden="true" className="size-4" />
						)}
					</Button>
				</DropdownMenuTrigger>
				<DropdownMenuContent align="end">
					<DropdownMenuItem onClick={() => onViewHistory(task.name)}>
						<History aria-hidden="true" className="size-4" />
						{isHistoryOpen ? 'Hide history' : 'View history'}
					</DropdownMenuItem>
					<DropdownMenuItem
						disabled={triggerMutation.isPending}
						onClick={() => setConfirmRun(true)}>
						<Play aria-hidden="true" className="size-4" />
						Run now
					</DropdownMenuItem>
				</DropdownMenuContent>
			</DropdownMenu>
			<span className="sr-only" role="status">
				{triggerMutation.isPending ? `Running ${title}` : ''}
			</span>

			{/* Running a job off-schedule is a real side effect; it gets the same confirmation
			    step every other mutating row action on this rail has. */}
			<ConfirmAlertDialog
				confirmText="Run now"
				description={`It runs once now, outside its schedule (${intervalInWords(task.cronExpression)}), and the schedule stays as it is. What it does: ${task.description}`}
				isOpen={confirmRun}
				isPending={triggerMutation.isPending}
				onConfirm={() => {
					setConfirmRun(false);
					triggerMutation.mutate();
				}}
				onOpenChange={setConfirmRun}
				title={`Run “${title}” now?`}
			/>
		</div>
	);
}

export { TaskActionsCell, TaskEnabledCell };
