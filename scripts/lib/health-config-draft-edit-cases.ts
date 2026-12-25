/**
 * The edit-lifecycle cases of test:health-config-draft (11 to 13): what a keystroke does to the
 * operator's edits when the saved config moves under them, by refetch or by an optimistic save.
 * Split from scripts/test-health-config-draft.ts to keep each file under the line limit.
 */
import {
	checkDraft,
	editField,
	editsAfterSave,
	hasUnsavedEdits,
	type NumericHealthConfig,
	viewOf,
} from '../../frontend/src/pages/settings/health/healthConfigDraft.ts';

type Expect = (condition: boolean, message: string) => void;

/**
 * 11. Undo, then refetch (Roger #71530): typing 14 and then 30 back over a saved 30 clears the
 * override, so after a refetch of 90 a Save of only memory leaves retention alone. Text that
 * differs from the saved value, an edit made beside a pending save included, is kept.
 */
function undoCases(expect: Expect, opened: NumericHealthConfig): void {
	const refetched = { ...opened, logRetentionDays: 90 };
	let typed = editField({}, 'logRetentionDays', '14', opened, []);
	typed = editField(typed, 'logRetentionDays', '30', opened, []);
	expect(
		typed.logRetentionDays === undefined,
		`11: typing the saved value back clears it, got ${JSON.stringify(typed)}`,
	);
	const withMemory = editField(typed, 'memoryHeapDegradedThreshold', '80', opened, []);
	const patch = checkDraft(withMemory, refetched).patch;
	expect(
		JSON.stringify(patch) === JSON.stringify({ memoryHeapDegradedThreshold: 0.8 }) &&
			viewOf(withMemory, refetched).logRetentionDays === '90',
		`11: after undo and a refetch, retention is not sent, got ${JSON.stringify(patch)}`,
	);
	expect(
		editField({}, 'logRetentionDays', '14', opened, []).logRetentionDays === '14',
		'11: a real edit is kept',
	);
	const optimistic = { ...opened, logRetentionDays: 14 };
	const inFlight = editField(
		{ logRetentionDays: '14' },
		'memoryHeapDegradedThreshold',
		'80',
		optimistic,
		['logRetentionDays'],
	);
	expect(
		inFlight.logRetentionDays === '14' && inFlight.memoryHeapDegradedThreshold === '80',
		'11: an edit made while the save is in flight is kept beside the submitted one',
	);
}

/**
 * 12. Same-field rollback (Roger #71567): save retention 14 over 30, the optimistic update
 * publishes 14, and while the save is pending the operator types 15 and then 14 again. A pending
 * key is never cleared against its optimistic value, so a failed save that rolls back to 30 leaves
 * the 14 for retry, and a successful one drops it as submitted.
 */
function rollbackCases(expect: Expect, opened: NumericHealthConfig): void {
	const optimistic = { ...opened, logRetentionDays: 14 };
	const submitted = { logRetentionDays: '14' };
	let pending = editField(submitted, 'logRetentionDays', '15', optimistic, ['logRetentionDays']);
	pending = editField(pending, 'logRetentionDays', '14', optimistic, ['logRetentionDays']);
	expect(
		pending.logRetentionDays === '14',
		`12: the 14 retyped while pending is kept, got ${JSON.stringify(pending)}`,
	);
	const retry = checkDraft(pending, opened).patch;
	expect(
		JSON.stringify(retry) === JSON.stringify({ logRetentionDays: 14 }) &&
			viewOf(pending, opened).logRetentionDays === '14',
		`12: after a failed save rolls back to 30, the 14 is shown and sent on retry, got ${JSON.stringify(retry)}`,
	);
	expect(
		editsAfterSave(pending, submitted).logRetentionDays === undefined,
		'12: after a successful save, the 14 is dropped as submitted',
	);
	const settled = editField({ logRetentionDays: '14' }, 'logRetentionDays', '30', opened, []);
	expect(
		settled.logRetentionDays === undefined,
		'12: with no save pending, the settled undo still clears',
	);
}

/**
 * 13. Only the pending patch's keys are held (Roger #71585). During a memory-only save, retention
 * typed 14 and back to its saved 30 still clears, so after the save and a refetch of 90 an
 * unrelated Save leaves retention alone. And (Morticia #71571) a pending field typed back to its
 * pre-save value, 30 during a save of 14, stays as the operator's edit.
 */
function pendingKeyCases(expect: Expect, opened: NumericHealthConfig): void {
	const memoryPending = { ...opened, memoryHeapDegradedThreshold: 0.8 };
	const held = ['memoryHeapDegradedThreshold'] as const;
	let other = editField(
		{ memoryHeapDegradedThreshold: '80' },
		'logRetentionDays',
		'14',
		memoryPending,
		held,
	);
	other = editField(other, 'logRetentionDays', '30', memoryPending, held);
	expect(
		other.logRetentionDays === undefined,
		`13: an undo outside the pending save clears, got ${JSON.stringify(other)}`,
	);
	const afterSave = editsAfterSave(other, { memoryHeapDegradedThreshold: '80' });
	const refetched = { ...memoryPending, logRetentionDays: 90 };
	const next = checkDraft({ ...afterSave, diskSpaceDegradedThreshold: '25' }, refetched).patch;
	expect(
		JSON.stringify(next) === JSON.stringify({ diskSpaceDegradedThreshold: 0.25 }) &&
			viewOf(afterSave, refetched).logRetentionDays === '90',
		`13: after the save and a refetch of 90, an unrelated Save leaves retention alone, got ${JSON.stringify(next)}`,
	);
	const optimistic = { ...opened, logRetentionDays: 14 };
	const typedBack = editField({ logRetentionDays: '14' }, 'logRetentionDays', '30', optimistic, [
		'logRetentionDays',
	]);
	const resolved = editsAfterSave(typedBack, { logRetentionDays: '14' });
	expect(
		resolved.logRetentionDays === '30' &&
			JSON.stringify(checkDraft(resolved, optimistic).patch) ===
				JSON.stringify({ logRetentionDays: 30 }),
		`13: 30 typed back during a save of 14 stays as an edit, got ${JSON.stringify(resolved)}`,
	);
}

/** 14. The page guards an edit until it is stored: while a save is in flight and after a refusal. */
function unsavedCases(expect: Expect, opened: NumericHealthConfig): void {
	const edits = { logRetentionDays: '14' };
	const saved = { ...opened, logRetentionDays: 14 };
	expect(!hasUnsavedEdits({}, opened, []), '14: an untouched form has nothing to lose');
	expect(hasUnsavedEdits(edits, opened, []), '14: a typed value is unsaved');
	expect(
		hasUnsavedEdits(edits, saved, ['logRetentionDays']),
		'14: a value in a save that is still in flight is unsaved',
	);
	expect(hasUnsavedEdits(edits, opened, []), '14: a refused save leaves its value unsaved');
	expect(
		!hasUnsavedEdits(editsAfterSave(edits, edits), saved, []),
		'14: a stored value is no longer unsaved',
	);
	const undone = editField(edits, 'logRetentionDays', '30', opened, []);
	expect(!hasUnsavedEdits(undone, opened, []), '14: typing the saved value back is not an edit');
}

/** Run cases 11 to 14 against the config the page opened with. */
export function runEditCases(expect: Expect, opened: NumericHealthConfig): void {
	undoCases(expect, opened);
	rollbackCases(expect, opened);
	pendingKeyCases(expect, opened);
	unsavedCases(expect, opened);
}
