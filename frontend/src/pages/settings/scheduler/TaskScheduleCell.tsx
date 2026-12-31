import { Check, Pencil, X } from 'lucide-react';
import { useId, useRef, useState } from 'react';

import type { TaskInfo } from '@/api/tasks';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
	INTERVAL_MAX_CHARS,
	intervalInWords,
	isEnterableInterval,
	shortInterval,
} from '@/lib/taskInterval';

import { useTaskUpdate } from './useTaskUpdate';

const FORMAT_HINT = 'Number and unit: ms, s, m, h or d. For example 30m or 6h.';

/** Why the editor won't save this interval, or null when it will. */
function intervalProblem(value: string): null | string {
	if (isEnterableInterval(value)) return null;
	return value === '' ? 'Enter an interval.' : `“${value}” is not an interval.`;
}

/**
 * The editor of a task's interval, in the table's own cell.
 *
 * A wrong interval is explained below the field and stays there until the text changes. It used to
 * be a toast, which went away while the wrong text was still in the field.
 */
function TaskScheduleEditor({ onClose, task }: { onClose: () => void; task: TaskInfo }) {
	const updateMutation = useTaskUpdate(task);
	const hintId = useId();
	const inputRef = useRef<HTMLInputElement>(null);
	// Kept from the moment it opened: the list may bring a newer interval meanwhile, and text that
	// nobody touched must not be saved over it.
	const [opened] = useState(() => shortInterval(task.cronExpression));
	const [value, setValue] = useState(opened);
	const [problem, setProblem] = useState<null | string>(null);
	const isSaving = updateMutation.isPending;

	function handleSave() {
		if (isSaving) return;
		const trimmed = value.trim();
		if (trimmed === opened) {
			onClose();
			return;
		}
		const found = intervalProblem(trimmed);
		if (found) {
			setProblem(found);
			inputRef.current?.focus();
		} else {
			updateMutation.mutate({ cronExpression: trimmed }, { onSuccess: onClose });
		}
	}

	function handleCancel() {
		if (!isSaving) onClose();
	}

	return (
		// As wide as the column, so that the table stays where it is when the editor opens.
		<div className="w-36">
			<div className="flex items-center gap-1">
				<Input
					aria-describedby={hintId}
					aria-invalid={problem !== null}
					aria-label={`Schedule of ${task.title}`}
					autoComplete="off"
					className="h-7 min-w-0 flex-1 px-2 text-sm"
					maxLength={INTERVAL_MAX_CHARS}
					onChange={(event) => {
						setValue(event.target.value);
						setProblem(null);
					}}
					onKeyDown={(event) => {
						if (event.key === 'Enter') handleSave();
						if (event.key === 'Escape') handleCancel();
					}}
					readOnly={isSaving}
					ref={inputRef}
					value={value}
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
			<div className="mt-1 text-xs whitespace-normal" id={hintId}>
				{problem ? (
					<p className="wrap-anywhere text-destructive" role="alert">
						{problem} {FORMAT_HINT}
					</p>
				) : (
					<p className="text-muted-foreground">{FORMAT_HINT}</p>
				)}
			</div>
			<span className="block text-xs text-muted-foreground" role="status">
				{isSaving ? 'Saving schedule…' : ''}
			</span>
		</div>
	);
}

function TaskScheduleCell({ task }: { task: TaskInfo }) {
	const [isEditing, setIsEditing] = useState(false);

	if (isEditing) return <TaskScheduleEditor onClose={() => setIsEditing(false)} task={task} />;

	return (
		/*
		 * The only editable field in the row, so it reads as a value and not as metadata: the row's
		 * own size and full foreground, and a pencil that is visible before you reach for it.
		 */
		<button
			className="group flex items-center gap-1.5 text-sm hover:text-foreground"
			onClick={() => setIsEditing(true)}
			title={`Edit schedule for ${task.title}`}
			type="button">
			<span className="inline-block first-letter:uppercase">
				{intervalInWords(task.cronExpression)}
			</span>
			<Pencil
				aria-hidden="true"
				className="size-3 text-muted-foreground opacity-50 transition-opacity group-hover:opacity-100"
			/>
		</button>
	);
}

export { TaskScheduleCell };
