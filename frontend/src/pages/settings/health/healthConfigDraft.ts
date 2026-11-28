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
 * The fields the operator changed: a field whose text differs from what the saved config shows.
 * An untouched field keeps its stored value exactly, so a stored 0.851, shown as 85, is never
 * rewritten as 0.85 by saving another field.
 *
 * @param draft - The text in the five fields.
 * @param config - The saved configuration.
 * @returns The edited fields, in page order.
 */
export function editedKeys(draft: NumericDraft, config: NumericHealthConfig): NumericKey[] {
	const shown = draftFromConfig(config);
	return NUMERIC_KEYS.filter((key) => draft[key].trim() !== shown[key]);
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
 * 3650. With every edited field valid, the edited values combined with the stored values of the
 * rest must pass validateThresholdCrossing; a crossing error marks both fields of its pair.
 *
 * @param draft - The text in the five fields.
 * @param config - The saved configuration the draft started from.
 * @returns The errors, the first invalid field and the patch (null when invalid or unchanged).
 */
export function checkDraft(draft: NumericDraft, config: NumericHealthConfig): DraftCheck {
	const errors: Partial<Record<NumericKey, string>> = {};
	const patch: Partial<NumericHealthConfig> = {};
	for (const key of editedKeys(draft, config)) {
		const parsed = parseField(key, draft[key]);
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
 * After a successful save, restart from the saved values only the fields still holding what was
 * submitted. The inputs stay editable while the save is in flight, so a field changed since then
 * keeps the operator's newer text.
 *
 * @param current - The draft now.
 * @param submitted - The draft that was saved.
 * @param saved - The configuration the server returned.
 * @returns The next draft.
 */
export function draftAfterSave(
	current: NumericDraft,
	submitted: NumericDraft,
	saved: NumericHealthConfig,
): NumericDraft {
	const fresh = draftFromConfig(saved);
	const next = { ...current };
	for (const key of NUMERIC_KEYS) if (current[key] === submitted[key]) next[key] = fresh[key];
	return next;
}
