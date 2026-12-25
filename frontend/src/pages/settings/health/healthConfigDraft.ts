/**
 * The System Health form's numeric rules, kept free of React so the form and its gate
 * (scripts/test-health-config-draft.ts) read the same rule.
 *
 * The five numeric settings are edited as local text drafts and saved together, never per
 * keystroke: saving on every change once let typing `14` into Log Retention persist `1`, and
 * scheduled cleanup then kept one day of health logs.
 */

/** The numeric slice of the health check configuration this form edits. */
export interface NumericHealthConfig {
	diskSpaceDegradedThreshold: number;
	diskSpaceUnhealthyThreshold: number;
	logRetentionDays: number;
	memoryHeapDegradedThreshold: number;
	memoryHeapUnhealthyThreshold: number;
}

export type ThresholdKey =
	| 'diskSpaceDegradedThreshold'
	| 'diskSpaceUnhealthyThreshold'
	| 'memoryHeapDegradedThreshold'
	| 'memoryHeapUnhealthyThreshold';

export type NumericKey = 'logRetentionDays' | ThresholdKey;

/** Each numeric field's text as the operator typed it. */
export type NumericDraft = Record<NumericKey, string>;

/** The order fields are checked and focused in, which is the order they appear on the page. */
export const NUMERIC_KEYS: readonly NumericKey[] = [
	'memoryHeapDegradedThreshold',
	'memoryHeapUnhealthyThreshold',
	'diskSpaceDegradedThreshold',
	'diskSpaceUnhealthyThreshold',
	'logRetentionDays',
];

const THRESHOLD_KEYS: readonly ThresholdKey[] = [
	'memoryHeapDegradedThreshold',
	'memoryHeapUnhealthyThreshold',
	'diskSpaceDegradedThreshold',
	'diskSpaceUnhealthyThreshold',
];

/** The backend's own bounds (backend/src/routes/health/alerts-config.ts). */
export const RETENTION_MIN_DAYS = 1;
export const RETENTION_MAX_DAYS = 3650;

/**
 * Validate threshold cross-constraints, mirroring the backend rules so the operator gets clear
 * feedback before anything is sent. Memory thresholds rise with severity (degraded < unhealthy);
 * disk free-space thresholds are inverted (degraded > unhealthy).
 *
 * @param config - The thresholds to check, as fractions.
 * @returns The message for the first broken rule, or null.
 */
export function validateThresholdCrossing(config: NumericHealthConfig): null | string {
	if (config.memoryHeapDegradedThreshold >= config.memoryHeapUnhealthyThreshold) {
		return 'Memory degraded threshold must be less than the unhealthy threshold.';
	}
	if (config.diskSpaceDegradedThreshold <= config.diskSpaceUnhealthyThreshold) {
		return 'Disk free-space degraded threshold must be greater than the unhealthy threshold (free-space thresholds are inverted).';
	}
	return null;
}

/**
 * The form's starting text: thresholds as whole percentages, retention in days.
 *
 * @param config - The loaded configuration.
 * @returns One draft string per numeric field.
 */
export function draftFromConfig(config: NumericHealthConfig): NumericDraft {
	const draft = { logRetentionDays: String(config.logRetentionDays) } as NumericDraft;
	for (const key of THRESHOLD_KEYS) draft[key] = String(Math.round(config[key] * 100));
	return draft;
}

/** A whole number written in plain digits, or null for anything else (empty, `1.5`, `1e2`). */
function wholeNumber(text: string): null | number {
	const trimmed = text.trim();
	return /^\d+$/.test(trimmed) ? Number(trimmed) : null;
}

export interface DraftCheck {
	/** Per-field messages, keyed by field. */
	errors: Partial<Record<NumericKey, string>>;
	/** The first invalid field in page order, to receive focus. */
	firstInvalid: null | NumericKey;
	/** The changed values to send, thresholds as fractions; null when invalid or unchanged. */
	patch: null | Partial<NumericHealthConfig>;
}

/**
 * The operator's own edits: text for the fields they typed in, and nothing for the rest. The form
 * keeps only these, so a field the operator never touched always shows, validates against and
 * leaves alone the latest saved value, even when another session changes it and this one refetches.
 */
export type DraftEdits = Partial<NumericDraft>;

/**
 * What the five fields show: the operator's edits over the latest saved values.
 *
 * @param edits - The operator's edits.
 * @param config - The latest saved configuration.
 * @returns One string per field.
 */
export function viewOf(edits: DraftEdits, config: NumericHealthConfig): NumericDraft {
	return { ...draftFromConfig(config), ...edits };
}

/**
 * Record one keystroke's text for a field. Text equal to what the saved config shows is not an
 * edit, so it clears the field's override: typing 14 and then 30 back over a saved 30 leaves the
 * field untouched, and a later refetch of 90 shows 90 and is never reverted by a Save of another
 * field. That holds for every field outside a pending save, a save of other fields in flight
 * included, since the optimistic config only moves the fields being saved.
 *
 * A field that is in the pending save's patch shows the optimistic value, which a failed save
 * rolls back, so it is never cleared against it: saving 14, then typing 15 and 14 again (or 30)
 * while pending, keeps the text, so a failure leaves it for retry and a success drops it only if
 * it still equals what was submitted (editsAfterSave).
 *
 * @param edits - The operator's edits so far.
 * @param key - The field typed in.
 * @param text - The field's text now.
 * @param config - The latest saved configuration (optimistic for the pending keys).
 * @param pendingKeys - The fields in the save that is in flight; empty when none is.
 * @returns The next edits.
 */
export function editField(
	edits: DraftEdits,
	key: NumericKey,
	text: string,
	config: NumericHealthConfig,
	pendingKeys: readonly NumericKey[],
): DraftEdits {
	const next = { ...edits };
	if (!pendingKeys.includes(key) && text.trim() === draftFromConfig(config)[key])
		delete next[key];
	else next[key] = text;
	return next;
}

/**
 * The fields to send: those the operator edited to text that differs from what the latest saved
 * config shows. An untouched field is never sent, so saving one field can neither round a stored
 * 0.851 to 0.85 nor revert a value another session saved since this page loaded.
 *
 * @param edits - The operator's edits.
 * @param config - The latest saved configuration.
 * @returns The edited fields, in page order.
 */
export function editedKeys(edits: DraftEdits, config: NumericHealthConfig): NumericKey[] {
	const shown = draftFromConfig(config);
	return NUMERIC_KEYS.filter(
		(key) => edits[key] !== undefined && edits[key].trim() !== shown[key],
	);
}

/**
 * Whether leaving the page would lose an edit. A save that is still in flight counts: its fields
 * already show the new values, but a refused save hands them back to the operator to retry.
 *
 * @param edits - The operator's edits.
 * @param config - The latest saved configuration (optimistic for the pending keys).
 * @param pendingKeys - The fields in the save that is in flight; empty when none is.
 * @returns True while any edit is not stored yet.
 */
export function hasUnsavedEdits(
	edits: DraftEdits,
	config: NumericHealthConfig,
	pendingKeys: readonly NumericKey[],
): boolean {
	return pendingKeys.length > 0 || editedKeys(edits, config).length > 0;
}

/** The value an edited field's text stands for, or the message that refuses it. */
function parseField(key: NumericKey, text: string): { error: string } | { value: number } {
	const whole = wholeNumber(text);
	if (key === 'logRetentionDays') {
		if (whole === null || whole < RETENTION_MIN_DAYS || whole > RETENTION_MAX_DAYS) {
			return {
				error: `Enter a whole number of days from ${String(RETENTION_MIN_DAYS)} to ${String(RETENTION_MAX_DAYS)}.`,
			};
		}
		return { value: whole };
	}
	if (whole === null || whole > 100) return { error: 'Enter a whole percentage from 0 to 100.' };
	return { value: whole / 100 };
}

/** The pair a crossing message belongs to, so both of its fields are marked. */
function crossingPair(message: string): ThresholdKey[] {
	return message.startsWith('Memory')
		? ['memoryHeapDegradedThreshold', 'memoryHeapUnhealthyThreshold']
		: ['diskSpaceDegradedThreshold', 'diskSpaceUnhealthyThreshold'];
}

/**
 * Check the draft and build the one patch a Save sends.
 *
 * Only edited fields (editedKeys) are parsed and sent. Each edited threshold must be a whole
 * percentage from 0 through 100 and an edited retention a whole number of days from 1 through
 * 3650. With every edited field valid, the edited values combined with the latest saved values of
 * the rest must pass validateThresholdCrossing; a crossing error marks both fields of its pair.
 *
 * @param edits - The operator's edits.
 * @param config - The latest saved configuration.
 * @returns The errors, the first invalid field and the patch (null when invalid or unchanged).
 */
export function checkDraft(edits: DraftEdits, config: NumericHealthConfig): DraftCheck {
	const errors: Partial<Record<NumericKey, string>> = {};
	const patch: Partial<NumericHealthConfig> = {};
	for (const key of editedKeys(edits, config)) {
		const parsed = parseField(key, edits[key] ?? '');
		if ('error' in parsed) errors[key] = parsed.error;
		else patch[key] = parsed.value;
	}
	if (Object.keys(errors).length === 0) {
		const crossing = validateThresholdCrossing({ ...config, ...patch });
		if (crossing !== null) for (const key of crossingPair(crossing)) errors[key] = crossing;
	}
	const firstInvalid = NUMERIC_KEYS.find((key) => errors[key] !== undefined) ?? null;
	if (firstInvalid !== null) return { errors, firstInvalid, patch: null };
	return { errors, firstInvalid, patch: Object.keys(patch).length > 0 ? patch : null };
}

/**
 * After a successful save, drop the edits still holding what was submitted, so those fields show
 * the saved value again. The inputs stay editable while the save is in flight, so an edit changed
 * since then is kept.
 *
 * @param current - The edits now.
 * @param submitted - The edits that were saved.
 * @returns The edits that remain.
 */
export function editsAfterSave(current: DraftEdits, submitted: DraftEdits): DraftEdits {
	const next: DraftEdits = {};
	for (const key of NUMERIC_KEYS) {
		const text = current[key];
		if (text !== undefined && text !== submitted[key]) next[key] = text;
	}
	return next;
}
