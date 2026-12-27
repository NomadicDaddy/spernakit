/**
 * The part of test-template-deletions.ts about the app's package.json: a file the report says to
 * delete may still be run by a script there, and deleting the file alone leaves that script broken.
 * Kept apart so the test stays under the line cap; the assertions count through the caller's assert.
 */
import {
	type DeletionFixture,
	REMOVED_FILE,
	WITHHELD_FILE,
	WITHHELD_HISTORICAL,
} from './deletions-fixture.ts';

const ADVICE =
	"Remove a package.json script together with the file it runs, or the app's own checks";

/** The report's line for one file, or an empty string. */
function lineFor(output: string, filePath: string): string {
	return output.split('\n').find((line) => line.includes(filePath)) ?? '';
}

/** Leaves the fixture as it found it, except that package.json has no scripts either way. */
export function checkDeletionPackageScripts(
	fixture: DeletionFixture,
	assert: (condition: boolean, message: string) => void,
): void {
	const writePackage = (scripts: Record<string, string>): void =>
		fixture.write(
			'package.json',
			JSON.stringify({ name: 'fixture-app', scripts, spernakit_version: '9.0.0' }),
		);
	const report = (): string => fixture.runDrift(['--target-version', '9.1.0']).output;

	fixture.write(WITHHELD_FILE, WITHHELD_HISTORICAL);
	writePackage({ 'check:other': 'bun scripts/check-other.ts' });
	const without = report();
	assert(
		lineFor(without, WITHHELD_FILE).endsWith('(template-only at v9.1.0, a template copy)') &&
			!without.includes(ADVICE),
		`A file no script runs must be reported as before:\n${without}`,
	);

	writePackage({
		'audit:fleet': `bun run check:other && bun ./${WITHHELD_FILE} --all`,
		'check:fleet-manifest': `bun ${WITHHELD_FILE}`,
		'check:other': 'bun scripts/check-other.ts',
	});
	const withScripts = report();
	assert(
		lineFor(withScripts, WITHHELD_FILE).endsWith(
			'(template-only at v9.1.0, a template copy; run by audit:fleet, check:fleet-manifest)',
		),
		`Every script that runs the file must be named, and no other:\n${withScripts}`,
	);
	assert(
		lineFor(withScripts, REMOVED_FILE) === lineFor(without, REMOVED_FILE),
		`A script must not change the line of a file it doesn't run:\n${withScripts}`,
	);
	assert(
		withScripts.includes(ADVICE) && withScripts.includes('Delete these files'),
		`The advice must cover the scripts too:\n${withScripts}`,
	);

	fixture.remove(WITHHELD_FILE);
	writePackage({});
}
