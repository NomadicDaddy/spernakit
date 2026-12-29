import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Check, History, MoreHorizontal, Pencil, Play, X } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';

import type { TaskInfo } from '@/api/tasks';

import { triggerTask, updateTask } from '@/api/tasks';
import { ConfirmAlertDialog } from '@/components/shared/ConfirmAlertDialog';
import { Spinner } from '@/components/shared/Spinner';
import { Button } from '@/components/ui/button';
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { useFormatters } from '@/hooks/useFormatters';
import { formatScheduleExpression } from '@/lib/formatters';

import { taskLabel, taskRunNote } from './taskLabel';

const SCHEDULE_PATTERN = /^\d+(ms|[dhms])$/;

/**
 * The interactive cells of the scheduled-tasks table.
 *
 * These were one `TaskRow` component that rendered a whole `<TableRow>` by hand. Moving the list
 * onto the shared `DataTable` means the table owns the row, so each piece of behaviour that used
 * to live in that row becomes the cell renderer of its own column.
 */

function useTaskUpdate(name: string) {
	const queryClient = useQueryClient();

	return useMutation({
		mutationFn: (payload: { cronExpression?: string; enabled?: boolean }) =>
			updateTask(name, payload),
		onError: () => {
			toast.error(`Couldn't update ${taskLabel(name)}. Try again.`);
		},
		onSuccess: () => {
			toast.success(`Task ${taskLabel(name)} updated`);
			// Returned, so the update counts as pending until the row shows the new values.
			return queryClient.invalidateQueries({ queryKey: ['tasks'] });
		},
	});
}

function TaskEnabledCell({ task }: { task: TaskInfo }) {
	const updateMutation = useTaskUpdate(task.name);

	return (
		<Switch
			aria-label={`Toggle ${taskLabel(task.name)}`}
			checked={task.enabled}
			disabled={updateMutation.isPending}
			onCheckedChange={(checked) => updateMutation.mutate({ enabled: checked })}
		/>
	);
}

function TaskScheduleCell({ task }: { task: TaskInfo }) {
	const updateMutation = useTaskUpdate(task.name);
	/** The interval the editor opened with and the text in it now; null while it is closed. */
	const [draft, setDraft] = useState<{ opened: string; value: string } | null>(null);
	const isSaving = updateMutation.isPending;

	function handleSave() {
		if (!draft || isSaving) return;
		const trimmed = draft.value.trim();
		if (!SCHEDULE_PATTERN.test(trimmed)) {
			toast.error('Invalid schedule. Use format like "6h", "30m", "10s", "5000ms".');
			return;
		}
		if (trimmed === draft.opened) {
			setDraft(null);
			return;
		}
		updateMutation.mutate({ cronExpression: trimmed }, { onSuccess: () => setDraft(null) });
	}

	function handleCancel() {
		if (!isSaving) setDraft(null);
	}

	function handleChange(value: string) {
		setDraft((current) => current && { ...current, value });
	}

	if (draft) {
		return (
			<div>
				<div className="flex items-center gap-1">
					<Input
						aria-label={`Edit schedule for ${taskLabel(task.name)}`}
						autoComplete="off"
						className="h-7 min-w-0 flex-1 font-mono text-xs"
						onChange={(e) => handleChange(e.target.value)}
						onKeyDown={(e) => {
							if (e.key === 'Enter') handleSave();
							if (e.key === 'Escape') handleCancel();
						}}
						readOnly={isSaving}
						value={draft.value}
					/>
					<Button
						aria-label="Save schedule"
						disabled={isSaving}
						onClick={handleSave}
						size="icon-xs"
						title="Save"
						variant="ghost">
						<Check className="size-3.5 text-success" />
					</Button>
					<Button
						aria-label="Cancel edit"
						disabled={isSaving}
						onClick={handleCancel}
						size="icon-xs"
						title="Cancel"
						variant="ghost">
						<X className="size-3.5 text-destructive" />
					</Button>
				</div>
				<span className="block text-xs text-muted-foreground" role="status">
					{isSaving ? 'Saving schedule…' : ''}
				</span>
			</div>
		);
	}

	return (
		/*
		 * The only editable field in the row, and it used to be styled as the least important thing
		 * on it: 12px monospace in `text-muted-foreground`, two steps below the 14px task name and
		 * the 14px Last Run beside it, with a pencil at `opacity-0` until hover. At rest the values
		 * read as static metadata and nothing said the column could be clicked. Row baseline, full
		 * foreground, and a pencil that is visible before you reach for it.
		 */
		<button
			className="group flex items-center gap-1.5 font-mono text-sm hover:text-foreground"
			onClick={() => setDraft({ opened: task.cronExpression, value: task.cronExpression })}
			title={`Edit schedule for ${taskLabel(task.name)}`}
			type="button">
			{formatScheduleExpression(task.cronExpression)}
			<Pencil
				aria-hidden="true"
				className="size-3 text-muted-foreground opacity-50 transition-opacity group-hover:opacity-100"
			/>
		</button>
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
	const label = taskLabel(task.name);

	const triggerMutation = useMutation({
		mutationFn: () => triggerTask(task.name),
		// Also after a refusal: the row may still show the state from before the run in progress.
		onSettled: () => void queryClient.invalidateQueries({ queryKey: ['tasks'] }),
		onSuccess: (response) => {
			if (response.data.error) {
				toast.error(`Task ${label} failed: ${response.data.error}`);
			} else {
				toast.success(
					`Task ${label} completed in ${formatDuration(response.data.durationMs)}`,
				);
			}
		},
	});

	return (
		<>
			{/*
			 * The row-action idiom /settings/users established: one `MoreHorizontal` trigger over
			 * labelled items. These were two unlabelled 36px ghost glyphs, which put "fire a
			 * background job now" one click from a bare triangle with no label and no confirmation,
			 * while the far safer "Edit user" sat behind a menu two surfaces away.
			 */}
			<DropdownMenu>
				<DropdownMenuTrigger asChild>
					<Button aria-label={`Actions for ${label}`} size="icon" variant="ghost">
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
				{triggerMutation.isPending ? `Running ${label}` : ''}
			</span>

			{/* Running a job off-schedule is a real side effect; it gets the same confirmation
			    step every other mutating row action on this rail has. */}
			<ConfirmAlertDialog
				confirmText="Run now"
				description={`Run ${label} immediately, outside its ${formatScheduleExpression(task.cronExpression)} schedule. It runs once now; the schedule is unchanged. ${taskRunNote(task.name)}`.trimEnd()}
				isOpen={confirmRun}
				isPending={triggerMutation.isPending}
				onConfirm={() => {
					setConfirmRun(false);
					triggerMutation.mutate();
				}}
				onOpenChange={setConfirmRun}
				title={`Run ${label} now?`}
			/>
		</>
	);
}

export { TaskActionsCell, TaskEnabledCell, TaskScheduleCell };
