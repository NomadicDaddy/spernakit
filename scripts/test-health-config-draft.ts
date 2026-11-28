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
 * 9. After a save, only fields still holding the submitted text restart from the saved values; a
 *    field edited while the save was in flight keeps the newer text.
 */
import { exit } from 'node:process';

import {
	checkDraft,
	draftAfterSave,
	draftFromConfig,
	type NumericHealthConfig,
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

const submitted = { ...shown, logRetentionDays: '14' };
const current = { ...submitted, memoryHeapDegradedThreshold: '80' };
const after = draftAfterSave(current, submitted, { ...saved, logRetentionDays: 14 });
expect(
	after.logRetentionDays === '14' && after.memoryHeapDegradedThreshold === '80',
	`9: an edit made during the save survives, got ${JSON.stringify(after)}`,
);
const resaved = draftAfterSave(submitted, submitted, { ...saved, logRetentionDays: 21 });
expect(resaved.logRetentionDays === '21', '9: an unchanged field takes the saved value');

if (failures.length > 0) {
	console.error(
		`health config draft: ${String(failures.length)} failure(s) of ${String(checks)} checks`,
	);
	for (const failure of failures) console.error(`  - ${failure}`);
	exit(1);
}
console.log(`health config draft: all ${String(checks)} checks passed`);
