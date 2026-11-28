#!/usr/bin/env bun
/**
 * Regression test for audit-web-design-guidelines-1795852658-system-health-saves-partial-numbers-
 * while-the-operator-is-typing: the System Health numeric settings are drafts checked and saved
 * together, so a half-typed value is never sent.
 *
 * The rule lives in frontend/src/pages/settings/health/healthConfigDraft.ts. The page itself, that
 * typing sends nothing before Save and that Save sends the value, is TC-007 in
 * tests/regression-suite.md, which runs in-page events against the built app.
 * 1. draftFromConfig shows thresholds as whole percentages and retention in days.
 * 2. An untouched draft builds no patch, including for a stored fraction like 0.851 shown as 85.
 * 3. A changed retention builds a patch of that field alone; changed thresholds go as fractions.
 * 4. Retention must be a whole number from 1 to 3650; 0, 3651, 1.5, 1e2 and empty are refused.
 * 5. Thresholds must be whole percentages from 0 to 100; 101, -1, 2.5 and empty are refused.
 * 6. The memory pair must rise (degraded < unhealthy) and the disk pair fall (degraded > unhealthy);
 *    a crossing marks both fields of its pair, and nothing is sent.
 * 7. The first invalid field, in page order, is the one to focus.
 * 8. Saving retention leaves an untouched fractional threshold (0.851) out of the patch, and the
 *    pair check uses the stored value of an untouched field: degraded 85 against a stored
 *    unhealthy 0.854 (shown as 85) is valid.
 * 9. After a save, only edits still holding the submitted text are dropped (those fields then show
 *    the saved value); a field edited while the save was in flight keeps the newer text.
 * 10. The form holds only the operator's edits: after another session saves retention 90 and this
 *    tab refetches, editing the memory threshold sends that field alone, the untouched retention
 *    shows 90, and the pair check uses the refetched values.
 * 11. editField: typing a field back to its saved value clears the override, so an undo followed
 *    by a refetch of 90 is never reverted; any other text, an in-flight edit included, is kept.
 * 12. While a save is pending nothing is cleared against the optimistic value: a 14 retyped during
 *    the save survives a failed save's rollback to 30 for retry, and is dropped after a success.
 * Cases 1 to 8 pass whole drafts; a field equal to what the saved config shows counts as unedited.
 */
import { exit } from 'node:process';

import {
	checkDraft,
	draftFromConfig,
	editField,
	editsAfterSave,
	type NumericHealthConfig,
	viewOf,
} from '../frontend/src/pages/settings/health/healthConfigDraft.ts';

const failures: string[] = [];
let checks = 0;
function expect(condition: boolean, message: string): void {
	checks += 1;
	if (!condition) failures.push(message);
}

const saved: NumericHealthConfig = {
	diskSpaceDegradedThreshold: 0.2,
	diskSpaceUnhealthyThreshold: 0.05,
	logRetentionDays: 30,
	memoryHeapDegradedThreshold: 0.85,
	memoryHeapUnhealthyThreshold: 0.95,
};
const shown = draftFromConfig(saved);
const withField = (key: keyof NumericHealthConfig, text: string) => ({ ...shown, [key]: text });

const expectedDraft: Record<string, string> = {
	diskSpaceDegradedThreshold: '20',
	diskSpaceUnhealthyThreshold: '5',
	logRetentionDays: '30',
	memoryHeapDegradedThreshold: '85',
	memoryHeapUnhealthyThreshold: '95',
};
expect(
	Object.keys(shown).length === 5 &&
		Object.entries(expectedDraft).every(
			([key, text]) => shown[key as keyof NumericHealthConfig] === text,
		),
	`1: draft ${JSON.stringify(shown)}`,
);

expect(checkDraft(shown, saved).patch === null, '2: an untouched draft sends nothing');
const fractional = { ...saved, memoryHeapDegradedThreshold: 0.851 };
expect(
	checkDraft(draftFromConfig(fractional), fractional).patch === null,
	'2: a stored 0.851 shown as 85 is not rewritten',
);

const retention = checkDraft(withField('logRetentionDays', '14'), saved);
expect(
	JSON.stringify(retention.patch) === JSON.stringify({ logRetentionDays: 14 }),
	`3: retention patch ${JSON.stringify(retention.patch)}`,
);
const thresholds = checkDraft(
	{ ...shown, diskSpaceDegradedThreshold: '25', memoryHeapUnhealthyThreshold: '97' },
	saved,
);
expect(
	thresholds.patch?.memoryHeapUnhealthyThreshold === 0.97 &&
		thresholds.patch.diskSpaceDegradedThreshold === 0.25 &&
		Object.keys(thresholds.patch).length === 2,
	`3: threshold patch ${JSON.stringify(thresholds.patch)}`,
);

for (const bad of ['0', '3651', '1.5', '1e2', '', ' ']) {
	const result = checkDraft(withField('logRetentionDays', bad), saved);
	expect(
		result.patch === null && result.errors.logRetentionDays !== undefined,
		`4: retention "${bad}" must be refused`,
	);
}
expect(
	checkDraft(withField('logRetentionDays', '3650'), saved).patch !== null,
	'4: 3650 is allowed',
);
expect(checkDraft(withField('logRetentionDays', '1'), saved).patch !== null, '4: 1 is allowed');

for (const bad of ['101', '-1', '2.5', '']) {
	const result = checkDraft(withField('diskSpaceUnhealthyThreshold', bad), saved);
	expect(
		result.patch === null && result.errors.diskSpaceUnhealthyThreshold !== undefined,
		`5: threshold "${bad}" must be refused`,
	);
}
expect(
	checkDraft(withField('diskSpaceUnhealthyThreshold', '0'), saved).patch !== null,
	'5: 0 is allowed',
);

const memoryCross = checkDraft(withField('memoryHeapDegradedThreshold', '96'), saved);
expect(
	memoryCross.patch === null &&
		memoryCross.errors.memoryHeapDegradedThreshold ===
			'Memory degraded threshold must be less than the unhealthy threshold.' &&
		memoryCross.errors.memoryHeapUnhealthyThreshold ===
			memoryCross.errors.memoryHeapDegradedThreshold,
	`6: memory crossing ${JSON.stringify(memoryCross.errors)}`,
);
const diskCross = checkDraft(withField('diskSpaceUnhealthyThreshold', '20'), saved);
expect(
	diskCross.patch === null &&
		diskCross.errors.diskSpaceDegradedThreshold?.startsWith('Disk free-space degraded') ===
			true &&
		diskCross.errors.diskSpaceUnhealthyThreshold ===
			diskCross.errors.diskSpaceDegradedThreshold,
	`6: disk crossing ${JSON.stringify(diskCross.errors)}`,
);

const two = checkDraft({ ...shown, diskSpaceDegradedThreshold: 'x', logRetentionDays: '0' }, saved);
expect(
	two.firstInvalid === 'diskSpaceDegradedThreshold',
	`7: first invalid ${String(two.firstInvalid)}`,
);
expect(
	memoryCross.firstInvalid === 'memoryHeapDegradedThreshold',
	'7: a crossing focuses its first field',
);

const storedFraction = { ...saved, memoryHeapDegradedThreshold: 0.851 };
const retentionOnly = checkDraft(
	{ ...draftFromConfig(storedFraction), logRetentionDays: '14' },
	storedFraction,
);
expect(
	JSON.stringify(retentionOnly.patch) === JSON.stringify({ logRetentionDays: 14 }),
	`8: saving retention sends retention alone, got ${JSON.stringify(retentionOnly.patch)}`,
);
const nearPair = {
	...saved,
	memoryHeapDegradedThreshold: 0.8,
	memoryHeapUnhealthyThreshold: 0.854,
};
const nearCheck = checkDraft(
	{ ...draftFromConfig(nearPair), memoryHeapDegradedThreshold: '85' },
	nearPair,
);
expect(
	nearCheck.firstInvalid === null &&
		JSON.stringify(nearCheck.patch) === JSON.stringify({ memoryHeapDegradedThreshold: 0.85 }),
	`8: the pair uses the stored 0.854, got ${JSON.stringify(nearCheck)}`,
);

const submitted = { logRetentionDays: '14' };
const during = { logRetentionDays: '14', memoryHeapDegradedThreshold: '80' };
const after = editsAfterSave(during, submitted);
expect(
	after.logRetentionDays === undefined && after.memoryHeapDegradedThreshold === '80',
	`9: the saved edit is dropped and one made during the save survives, got ${JSON.stringify(after)}`,
);
const retyped = editsAfterSave({ logRetentionDays: '21' }, submitted);
expect(
	retyped.logRetentionDays === '21',
	'9: a field retyped during the save keeps the newer text',
);
expect(
	viewOf(after, { ...saved, logRetentionDays: 14 }).logRetentionDays === '14',
	'9: a dropped edit shows the saved value',
);

// 10. Refetch (Roger #71497): the page opened with retention 30, another session saved 90, and
// this tab refetched. Editing only the memory threshold must not send retention, and the
// untouched field must show the new 90.
const opened = { ...saved };
const refetched = { ...saved, logRetentionDays: 90 };
const memoryOnly = { memoryHeapDegradedThreshold: '80' };
const afterRefetch = checkDraft(memoryOnly, refetched);
expect(
	JSON.stringify(afterRefetch.patch) === JSON.stringify({ memoryHeapDegradedThreshold: 0.8 }),
	`10: an untouched field is left out after a refetch, got ${JSON.stringify(afterRefetch.patch)}`,
);
expect(
	viewOf(memoryOnly, refetched).logRetentionDays === '90' &&
		viewOf(memoryOnly, opened).logRetentionDays === '30',
	'10: the untouched field shows the latest saved value',
);
const pairAfterRefetch = checkDraft(
	{ memoryHeapDegradedThreshold: '90' },
	{ ...saved, memoryHeapUnhealthyThreshold: 0.88 },
);
expect(
	pairAfterRefetch.patch === null &&
		pairAfterRefetch.errors.memoryHeapDegradedThreshold !== undefined,
	'10: the pair check uses the refetched unhealthy value (0.88), not the one the page opened with',
);

// 11. Undo, then refetch (Roger #71530): typing 14 and then 30 back over a saved 30 clears the
// override, so after a refetch of 90 a Save of only memory leaves retention alone. Text that
// differs from the saved value, an edit made while a save is in flight included, is kept.
let typed = editField({}, 'logRetentionDays', '14', opened, false);
typed = editField(typed, 'logRetentionDays', '30', opened, false);
expect(
	typed.logRetentionDays === undefined,
	`11: typing the saved value back clears it, got ${JSON.stringify(typed)}`,
);
const withMemory = editField(typed, 'memoryHeapDegradedThreshold', '80', opened, false);
const undoThenRefetch = checkDraft(withMemory, refetched);
expect(
	JSON.stringify(undoThenRefetch.patch) ===
		JSON.stringify({ memoryHeapDegradedThreshold: 0.8 }) &&
		viewOf(withMemory, refetched).logRetentionDays === '90',
	`11: after undo and a refetch, retention is not sent, got ${JSON.stringify(undoThenRefetch.patch)}`,
);
const kept = editField({}, 'logRetentionDays', '14', opened, false);
expect(kept.logRetentionDays === '14', '11: a real edit is kept');
const optimistic = { ...opened, logRetentionDays: 14 };
const inFlight = editField(
	{ logRetentionDays: '14' },
	'memoryHeapDegradedThreshold',
	'80',
	optimistic,
	true,
);
expect(
	inFlight.logRetentionDays === '14' && inFlight.memoryHeapDegradedThreshold === '80',
	'11: an edit made while the save is in flight is kept beside the submitted one',
);

// 12. Same-field rollback (Roger #71567): save retention 14 over 30, the optimistic update
// publishes 14, and while the save is pending the operator types 15 and then 14 again. Nothing is
// cleared against the optimistic value, so if the save fails and the query rolls back to 30 the
// 14 is still there to retry; if it succeeds, the 14 is dropped as submitted.
const submittedRetention = { logRetentionDays: '14' };
let pending = editField(submittedRetention, 'logRetentionDays', '15', optimistic, true);
pending = editField(pending, 'logRetentionDays', '14', optimistic, true);
expect(
	pending.logRetentionDays === '14',
	`12: the 14 retyped while pending is kept, got ${JSON.stringify(pending)}`,
);
const retry = checkDraft(pending, opened);
expect(
	JSON.stringify(retry.patch) === JSON.stringify({ logRetentionDays: 14 }) &&
		viewOf(pending, opened).logRetentionDays === '14',
	`12: after a failed save rolls back to 30, the 14 is shown and sent on retry, got ${JSON.stringify(retry.patch)}`,
);
expect(
	editsAfterSave(pending, submittedRetention).logRetentionDays === undefined,
	'12: after a successful save, the 14 is dropped as submitted',
);
const settledUndo = editField({ logRetentionDays: '14' }, 'logRetentionDays', '30', opened, false);
expect(
	settledUndo.logRetentionDays === undefined,
	'12: with no save pending, the settled undo still clears',
);

if (failures.length > 0) {
	console.error(
		`health config draft: ${String(failures.length)} failure(s) of ${String(checks)} checks`,
	);
	for (const failure of failures) console.error(`  - ${failure}`);
	exit(1);
}
console.log(`health config draft: all ${String(checks)} checks passed`);
