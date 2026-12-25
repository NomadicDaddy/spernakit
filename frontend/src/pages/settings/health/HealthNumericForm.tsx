import { type SyntheticEvent, useRef, useState } from 'react';
import { toast } from 'sonner';

import type { HealthCheckConfig } from '@/api/health';

import { UnsavedChangesGuard } from '@/components/shared/UnsavedChangesGuard';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

import {
	checkDraft,
	type DraftEdits,
	editField,
	editsAfterSave,
	hasUnsavedEdits,
	type NumericKey,
	RETENTION_MAX_DAYS,
	RETENTION_MIN_DAYS,
	viewOf,
} from './healthConfigDraft';

/** The slice of the update mutation the form uses: one patch, with per-call callbacks. */
export interface HealthConfigMutation {
	isPending: boolean;
	mutate: (
		updates: Partial<HealthCheckConfig>,
		options?: {
			onSettled?: () => void;
			onSuccess?: (response: { data: HealthCheckConfig }) => void;
		},
	) => void;
}

interface NumericField {
	description: string;
	id: string;
	key: NumericKey;
	label: string;
	max: number;
	min: number;
}

const fields: readonly NumericField[] = [
	{
		description:
			'Percentage of the memory limit in use above which memory is marked degraded, measured as resident set against the container or host limit',
		id: 'memoryDegraded',
		key: 'memoryHeapDegradedThreshold',
		label: 'Memory Degraded Threshold (%)',
		max: 100,
		min: 0,
	},
	{
		description:
			'Percentage of the memory limit in use above which memory is marked unhealthy, measured as resident set against the container or host limit',
		id: 'memoryUnhealthy',
		key: 'memoryHeapUnhealthyThreshold',
		label: 'Memory Unhealthy Threshold (%)',
		max: 100,
		min: 0,
	},
	{
		description: 'Free disk space percentage below which disk is marked degraded',
		id: 'diskDegraded',
		key: 'diskSpaceDegradedThreshold',
		label: 'Disk Free-Space Degraded Threshold (%)',
		max: 100,
		min: 0,
	},
	{
		description: 'Free disk space percentage below which disk is marked unhealthy',
		id: 'diskUnhealthy',
		key: 'diskSpaceUnhealthyThreshold',
		label: 'Disk Free-Space Unhealthy Threshold (%)',
		max: 100,
		min: 0,
	},
	{
		description: 'Health check logs older than this will be automatically cleaned up',
		id: 'logRetention',
		key: 'logRetentionDays',
		label: 'Log Retention (Days)',
		max: RETENTION_MAX_DAYS,
		min: RETENTION_MIN_DAYS,
	},
];

/**
 * The form's edit state and its one Save. Only the fields the operator typed in are held; every
 * other field shows the latest saved config, refetches included, and is never sent. An invalid
 * draft focuses its first invalid field and sends nothing; a failed save keeps the edits for
 * retry, and a successful one drops only the edits still holding what was submitted
 * (editsAfterSave), so an edit made during the save survives it. While a save is pending, the
 * fields in its patch show optimistic values, so editField clears nothing for those keys
 * (pendingKeys) and clears an undo for every other field as usual.
 */
function useNumericDraft(config: HealthCheckConfig, { mutate }: HealthConfigMutation) {
	const [edits, setEdits] = useState<DraftEdits>({});
	const [pendingKeys, setPendingKeys] = useState<NumericKey[]>([]);
	const [errors, setErrors] = useState<Partial<Record<NumericKey, string>>>({});
	const inputs = useRef<Partial<Record<NumericKey, HTMLInputElement | null>>>({});

	function save(event: SyntheticEvent) {
		event.preventDefault();
		const result = checkDraft(edits, config);
		setErrors(result.errors);
		if (result.firstInvalid !== null) {
			inputs.current[result.firstInvalid]?.focus();
			return;
		}
		if (result.patch === null) {
			toast.info('No changes to save');
			return;
		}
		const submitted = edits;
		setPendingKeys(Object.keys(result.patch) as NumericKey[]);
		mutate(result.patch, {
			onSettled: () => setPendingKeys([]),
			onSuccess: () => {
				setEdits((current) => editsAfterSave(current, submitted));
				toast.success('Health configuration saved');
			},
		});
	}

	const setField = (key: NumericKey, text: string) => {
		setEdits((prev) => editField(prev, key, text, config, pendingKeys));
	};
	const isDirty = hasUnsavedEdits(edits, config, pendingKeys);
	return { draft: viewOf(edits, config), errors, inputs, isDirty, save, setField };
}

/** One labelled number field, with its inline error tied to it by aria-describedby. */
function NumericFieldInput({
	error,
	field,
	inputRef,
	onChange,
	value,
}: {
	error: string | undefined;
	field: NumericField;
	inputRef: (el: HTMLInputElement | null) => void;
	onChange: (text: string) => void;
	value: string;
}) {
	const errorId = `${field.id}-error`;
	return (
		<div className="space-y-2">
			<Label htmlFor={field.id}>{field.label}</Label>
			<Input
				aria-describedby={error ? errorId : undefined}
				autoComplete="off"
				id={field.id}
				max={String(field.max)}
				min={String(field.min)}
				onChange={(e) => onChange(e.target.value)}
				ref={inputRef}
				step="1"
				type="number"
				value={value}
				{...(error ? { 'aria-invalid': true } : {})}
			/>
			{error ? (
				<p className="text-sm text-destructive" id={errorId}>
					{error}
				</p>
			) : null}
			<p className="text-xs text-muted-foreground">{field.description}</p>
		</div>
	);
}

/**
 * The five numeric health settings as one form. Each field edits a local text draft, and nothing
 * is sent until Save Health Configuration: saving per keystroke once let typing `14` into Log
 * Retention persist `1`. The inputs stay editable while a save is in flight; only the button is
 * disabled.
 *
 * @param props - The loaded config and the update mutation.
 * @param props.config - The saved configuration; the form mounts only once it has loaded.
 * @param props.updateConfigMutation - The existing update mutation, called once per Save.
 */
export function HealthNumericForm({
	config,
	updateConfigMutation,
}: {
	config: HealthCheckConfig;
	updateConfigMutation: HealthConfigMutation;
}) {
	const { draft, errors, inputs, isDirty, save, setField } = useNumericDraft(
		config,
		updateConfigMutation,
	);
	return (
		<form className="space-y-4" noValidate onSubmit={save}>
			<UnsavedChangesGuard isDirty={isDirty} />
			{/* One grid for all five numeric fields, so none stretches across the whole card. */}
			<div className="grid gap-4 md:grid-cols-2">
				{fields.map((field) => (
					<NumericFieldInput
						error={errors[field.key]}
						field={field}
						inputRef={(el) => {
							inputs.current[field.key] = el;
						}}
						key={field.id}
						onChange={(text) => setField(field.key, text)}
						value={draft[field.key]}
					/>
				))}
			</div>
			<Button disabled={updateConfigMutation.isPending} type="submit">
				Save Health Configuration
			</Button>
		</form>
	);
}
