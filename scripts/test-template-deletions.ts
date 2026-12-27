#!/usr/bin/env bun
/**
 * Regression test for detecting files the TEMPLATE removed but a derived app still carries.
 *
 * Removed template paths once vanished from drift enumeration while derived apps still carried them.
 * These assertions drive the shipped CLI against real Git tags, including owner-hook readiness.
 * The fixture harness lives in `lib/template/deletions-fixture.ts`.
 *
 * The fixture app is byte-identical to the template at its recorded version, so ordinary drift is
 * zero and every non-zero exit below is attributable to the deletion check alone. Assertion 8 makes
 * that baseline non-vacuous by proving drift still fails on its own.
 */

import { join } from 'node:path';
import { env, exit } from 'node:process';

import {
	APP_ONLY_FILE,
	createDeletionFixture,
	KEPT_FILE,
	REMOVED_FILE,
	REMOVED_SCAFFOLD,
	TEMPLATE_CONTENTS,
	WITHHELD_ADDED_CONTENT,
	WITHHELD_ADDED_LATER,
	WITHHELD_FILE,
	WITHHELD_HISTORICAL,
} from './lib/template/deletions-fixture.ts';
import { checkDeletionPackageScripts } from './lib/template/deletions-script-checks.ts';
import { checkDeletionDetectorUnits } from './lib/template/deletions-unit-checks.ts';

// This self-test is itself a step: the runner's skip-report path must never reach a gate it starts,
// or a fixture's deliberate skip would mark the whole step skipped.
delete env['SMOKESTACK_SKIP_REPORT'];

let checks = 0;

function assert(condition: boolean, message: string): void {
	if (!condition) throw new Error(message);
	checks++;
}

const fixture = createDeletionFixture(join(import.meta.dir, '..'));

try {
	// ===== 1. Without --target-version, behavior is unchanged: a clean app still passes. =====
	const baseline = fixture.runDrift([]);
	assert(
		baseline.exitCode === 0,
		`A clean app must still pass without --target-version:\n${baseline.output}`,
	);
	assert(
		!baseline.output.includes('REMOVED FROM TEMPLATE'),
		'The deletion check must not run unless --target-version is given',
	);

	// ===== 2. THE REGRESSION. The target tag dropped two files the app still carries. =====
	const detected = fixture.runDrift(['--target-version', '9.1.0']);
	assert(detected.exitCode !== 0, `A retained deletion must fail the gate:\n${detected.output}`);
	assert(
		detected.output.includes(REMOVED_FILE),
		`The failure must name the retained file:\n${detected.output}`,
	);
	assert(
		detected.output.includes('REMOVED FROM TEMPLATE'),
		'Retained deletions must be reported under their own banner, not as drift or missing files',
	);
	assert(
		detected.output.includes('v9.0.0') && detected.output.includes('v9.1.0'),
		'The report must name both compared versions so the operator can see the window',
	);
	assert(
		detected.output.includes('No template drift detected'),
		'Ordinary drift must be zero here, or the exit code proves nothing about deletions',
	);
	fixture.setHooksPath('old-hooks');
	const beforeOwnerMove = fixture.runDrift(['--target-version', '9.1.0']);
	assert(
		beforeOwnerMove.exitCode !== 0 &&
			beforeOwnerMove.output.includes('Re-point Git hooks first') &&
			!beforeOwnerMove.output.includes('Delete these files'),
		`The deletion report must withhold the delete instruction until owner move: ${beforeOwnerMove.output}`,
	);
	fixture.setHooksPath('scripts/smokestack/hooks');
	const missingHooks = fixture.runDrift(['--target-version', '9.1.0']);
	assert(
		missingHooks.output.includes('Re-point Git hooks first') &&
			!missingHooks.output.includes('Delete these files'),
		`A configured path without delivered hooks must withhold deletion advice: ${missingHooks.output}`,
	);
	fixture.deliverHooks();
	const deliveredHooks = fixture.runDrift(['--target-version', '9.1.0']);
	assert(
		deliveredHooks.output.includes('Delete these files'),
		`Delivered executable hooks must permit deletion advice: ${deliveredHooks.output}`,
	);

	// ===== 3. Scaffold-mapped paths are compared through toTemplatePath, in both directions. =====
	assert(
		detected.output.includes(REMOVED_SCAFFOLD),
		`A removed scaffold-mapped file must be reported under its APP path:\n${detected.output}`,
	);
	assert(
		!detected.output.includes('scaffolding/'),
		'Removed scaffold files must be named where the app has them, not at their template path',
	);
	// .gitignore survives at both tags, but ONLY as scaffolding/.gitignore — never at the app path.
	// A raw tree comparison would call it deleted at every version. This is the assertion that fails
	// if toTemplatePath is dropped from the still-shipped test.
	assert(
		!detected.output.includes('.gitignore'),
		`A scaffold-mapped file the target still ships must not be reported:\n${detected.output}`,
	);

	// ===== 4. App-authored files are never candidates. =====
	assert(
		!detected.output.includes(APP_ONLY_FILE),
		'A file at a path no compared tag ever shipped must not be reported as a template deletion',
	);
	assert(
		!detected.output.includes(KEPT_FILE),
		'A file the target version still ships must not be reported',
	);

	// ===== 5. A DELETED override suppresses the retention and prints its reason. =====
	fixture.write(
		'.templateoverrides',
		[
			'# Retained deliberately',
			`DELETED ${REMOVED_FILE} # still called by the legacy admin route`,
			`DELETED ${REMOVED_SCAFFOLD} # app formats dist/ on purpose`,
			'',
		].join('\n'),
	);
	const suppressed = fixture.runDrift(['--target-version', '9.1.0']);
	assert(
		suppressed.exitCode === 0,
		`A DELETED override must suppress the retained path:\n${suppressed.output}`,
	);
	assert(
		suppressed.output.includes('still called by the legacy admin route'),
		`The suppressed entry must print its recorded reason:\n${suppressed.output}`,
	);
	assert(
		suppressed.output.includes('[DELETED]'),
		'The suppressed entry must name the override action that suppressed it',
	);
	assert(
		!suppressed.output.includes('REMOVED FROM TEMPLATE'),
		'A fully suppressed run must not print the failing banner',
	);

	// ===== 6. A removed path the app EDITED is still a deletion, not drift. =====
	// Judged against the recorded version this file is 'drifted', and that label prescribes
	// restoring the template baseline — for a file the target has deleted. The deletion report has
	// to win, or the operator is sent to reconcile a file they are about to remove.
	fixture.remove('.templateoverrides');
	fixture.write(REMOVED_FILE, 'export const mfaRateLimit = 999; // locally patched\n');
	const edited = fixture.runDrift(['--target-version', '9.1.0']);
	assert(
		edited.exitCode !== 0 && edited.output.includes('REMOVED FROM TEMPLATE'),
		`An edited copy of a removed file must be reported as a deletion:\n${edited.output}`,
	);
	assert(
		edited.output.includes('No template drift detected'),
		`A removed path must not also be reported as drift:\n${edited.output}`,
	);

	// ===== 7. Once the app deletes the files, it is clean again — the check has an exit. =====
	fixture.remove(REMOVED_FILE);
	fixture.remove(REMOVED_SCAFFOLD);
	const resolved = fixture.runDrift(['--target-version', '9.1.0']);
	assert(
		resolved.exitCode === 0,
		`An app that dropped the removed files must pass with no override:\n${resolved.output}`,
	);
	assert(
		resolved.output.includes('No files retained from removed template paths'),
		'A clean deletion check must say so explicitly',
	);
	assert(
		!resolved.output.includes(REMOVED_FILE),
		'A file the app already dropped must not be reported — there is nothing to tell it',
	);
	// The same tree WITHOUT a target version is still legitimately missing two files: the app has
	// not moved off v9.0.0, which does ship them. Suppression is scoped to the comparison that
	// justifies it, and is not a permanent hole in the missing-file check.
	const withoutTarget = fixture.runDrift([]);
	assert(
		withoutTarget.exitCode !== 0 && withoutTarget.output.includes('Missing files'),
		`Deleting a file must still be missing against the recorded version:\n${withoutTarget.output}`,
	);
	fixture.restore(REMOVED_FILE);
	fixture.restore(REMOVED_SCAFFOLD, 'scaffolding/.prettierignore');

	// ===== 8. NEGATIVE CONTROL: ordinary drift still fails on its own. =====
	// Without this, assertions 1/5/6 could all pass because the checker silently stopped checking.
	fixture.write(KEPT_FILE, 'export const keep = false;\n');
	const drifted = fixture.runDrift([]);
	assert(
		drifted.exitCode !== 0 && drifted.output.includes(KEPT_FILE),
		`Ordinary drift must still fail independently of the deletion check:\n${drifted.output}`,
	);
	fixture.restore(KEPT_FILE);

	// ===== 9. A mistyped target tag fails; it must never exit 0. =====
	// The caller typed this version, so an unresolvable one is their error, not an unmet environmental
	// precondition. It matters because the check aborts the whole run: were this a skip, one typo
	// would exit 0 while also withholding the ordinary drift verdict, in the workflow where drift
	// matters most. Asserted with DRIFT_REQUIRED unset, since that is the case a skip would hide.
	const missingTag = fixture.runDrift(['--target-version', '99.0.0']);
	assert(
		missingTag.exitCode !== 0 && missingTag.output.includes('99.0.0'),
		`An unknown target tag must fail and name the version, not skip:\n${missingTag.output}`,
	);
	assert(
		!missingTag.output.includes('SKIPPED'),
		`An unknown target tag must not report itself as skipped:\n${missingTag.output}`,
	);
	const requiredSkip = fixture.runDrift(['--target-version', '99.0.0'], { DRIFT_REQUIRED: '1' });
	assert(
		requiredSkip.exitCode !== 0,
		'DRIFT_REQUIRED=1 must also reject an unresolvable target tag',
	);
	const noValue = fixture.runDrift(['--target-version']);
	assert(
		noValue.exitCode !== 0 && noValue.output.includes('--target-version requires a version'),
		`--target-version without a value must be rejected, not silently ignored:\n${noValue.output}`,
	);

	// ===== 10. A template copy of a template-only script is a deletion; an app's own file is not. =====
	// check-fleet-manifest.ts is init-excluded, so drift never compares it and no version "removes"
	// it: only provenance says the template wrote the app's copy. A never-refreshed copy holds an
	// older blob than the recorded version's, so any blob in the path's history up to v9.0.0 counts.
	fixture.remove(REMOVED_FILE);
	fixture.remove(REMOVED_SCAFFOLD);
	// The third copy is a CRLF checkout of the historical blob. The app's own attributes normalize
	// it, and hashAppFile applies them, so it still matches the LF blob in the template's history
	// (Roger #91316). Without the app's filters (`--no-filters`) it would hash differently.
	// Git for Windows sets core.autocrlf=true system-wide, which would normalize the copy that Linux
	// leaves alone, so these runs turn it off and only the app's attributes can normalize it.
	const autocrlfOff = {
		GIT_CONFIG_COUNT: '1',
		GIT_CONFIG_KEY_0: 'core.autocrlf',
		GIT_CONFIG_VALUE_0: 'false',
	};
	fixture.write('.gitattributes', '* text=auto eol=lf\n');
	const crlf = WITHHELD_HISTORICAL.replaceAll('\n', '\r\n');
	for (const copy of [WITHHELD_HISTORICAL, TEMPLATE_CONTENTS[WITHHELD_FILE] ?? '', crlf]) {
		fixture.write(WITHHELD_FILE, copy);
		const withheld = fixture.runDrift(['--target-version', '9.1.0'], autocrlfOff);
		assert(
			withheld.exitCode !== 0 &&
				withheld.output.includes(WITHHELD_FILE) &&
				withheld.output.includes('template-only at v9.1.0') &&
				withheld.output.includes('No template drift detected'),
			`A template copy of a template-only script must be a deletion:\n${withheld.output}`,
		);
	}
	fixture.remove('.gitattributes');
	// The loop leaves the CRLF copy, which no longer matches once the attributes are gone.
	fixture.write(WITHHELD_FILE, WITHHELD_HISTORICAL);
	fixture.write(
		'.templateoverrides',
		`DELETED ${WITHHELD_FILE} # kept for a local fleet audit\n`,
	);
	const kept = fixture.runDrift(['--target-version', '9.1.0'], autocrlfOff);
	assert(
		kept.exitCode === 0 && kept.output.includes('kept for a local fleet audit'),
		`A DELETED line must suppress a template-only copy:\n${kept.output}`,
	);
	fixture.remove('.templateoverrides');
	// Negative (Roger #91124): one file holds bytes no template commit ever had; the other matches
	// the target's blob exactly, but the recorded v9.0.0 never shipped that path, so the template
	// cannot have written the app's copy. Neither is the template's to delete.
	fixture.write(WITHHELD_FILE, 'export const fleetCheck = "our own";\n');
	fixture.write(WITHHELD_ADDED_LATER, WITHHELD_ADDED_CONTENT);
	const appOwned = fixture.runDrift(['--target-version', '9.1.0'], autocrlfOff);
	assert(
		appOwned.exitCode === 0 &&
			!appOwned.output.includes(WITHHELD_FILE) &&
			!appOwned.output.includes(WITHHELD_ADDED_LATER),
		`App-owned files at template-only paths must not be reported:\n${appOwned.output}`,
	);
	fixture.remove(WITHHELD_FILE);
	fixture.remove(WITHHELD_ADDED_LATER);
	fixture.restore(REMOVED_FILE);
	fixture.restore(REMOVED_SCAFFOLD, 'scaffolding/.prettierignore');
	checkDeletionPackageScripts(fixture, assert);
	// ===== 11. Detector unit behavior the CLI fixture cannot isolate (deletions-unit-checks.ts). =====
	checkDeletionDetectorUnits(assert);

	console.log(`Template deletion detection test passed (${checks} assertions).`);
} catch (err) {
	console.error(`[FAIL] ${err instanceof Error ? err.message : String(err)}`);
	exit(1);
} finally {
	fixture.cleanup();
}
