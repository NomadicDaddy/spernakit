/**
 * The isolation contract checks for the disposable auth fixture (auth-ordering-fixture.ts):
 * cleanup after a failed boot at each guarded step it can be made to fail at, each failure the
 * specific one that step raises; the checkout's config/ refused as an override under any alias;
 * the fixture's own temp root gone after a normal run; split-secret routing proved from an
 * overridden config directory with generated material only; and the project's config/ and data/
 * unchanged. This module is the one entry point for every isolation check, so a gate imports them
 * all from here; the metadata comparison lives in project-path-metadata.ts only for file size.
 */
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	symlinkSync,
	unlinkSync,
	writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { type FixtureOptions, startFixture } from './auth-ordering-fixture.ts';
import { removalState, removeTempRoot } from './fixture-teardown.ts';

type Fail = (message: string) => void;

/**
 * A root name no other boot can have. The system temp folder is shared, and another app's gate may
 * boot its own fixture there at the same moment, so a check must look for its own roots only.
 */
function ownRootPrefix(): string {
	return `spernakit-auth-ordering-${String(process.pid)}-${crypto.randomUUID().slice(0, 8)}-`;
}

function rootsNamed(prefix: string): string[] {
	return readdirSync(tmpdir()).filter((entry) => entry.startsWith(prefix));
}

/** One line naming an error by its type, code and message, for matching and for reports. */
function describeError(err: unknown): string {
	if (!(err instanceof Error)) return String(err);
	const code = (err as NodeJS.ErrnoException).code;
	return `${err.name}${code === undefined ? '' : ` ${code}`}: ${err.message}`;
}

/**
 * Boot a fixture that must be refused with `expected`, and assert the refusal left nothing behind.
 * A boot that succeeds instead is disposed, so it fails the check without leaking a root.
 *
 * @param repoRoot - The repository root handed to the fixture.
 * @param fail - The gate's failure collector.
 * @param label - The step this control fails, for the report.
 * @param options - What makes this boot fail; disposable unless the options say otherwise.
 * @param expected - The error this step raises, matched against its type, code and message.
 */
async function expectBootRefused(
	repoRoot: string,
	fail: Fail,
	label: string,
	options: FixtureOptions,
	expected: RegExp,
): Promise<void> {
	const rootPrefix = options.rootPrefix ?? ownRootPrefix();
	const expectedCwd = process.cwd();
	try {
		const booted = await startFixture(repoRoot, { disposable: true, ...options, rootPrefix });
		fail(`${label}: the boot was expected to fail but succeeded`);
		await booted.dispose();
	} catch (err) {
		const seen = describeError(err);
		if (!expected.test(seen)) fail(`${label}: expected ${String(expected)}, got ${seen}`);
	}
	if (process.cwd() !== expectedCwd) {
		fail(`${label}: a failed fixture boot must restore the original working directory`);
	}
	const leaked = rootsNamed(rootPrefix);
	if (leaked.length > 0) {
		fail(
			`${label}: a failed fixture boot must remove its own temp root, leaked: ${leaked.join(', ')}`,
		);
	}
}

/**
 * Fail a boot at each guarded step it can be driven to fail at, and check each cleans up:
 * the slug read (malformed defaults.json), the config load (a config directory beneath a plain
 * file), the migration (a malformed journal) and after the database and app exist (failAfterInit).
 *
 * @param repoRoot - The repository root.
 * @param fail - The gate's failure collector.
 */
async function expectFailureCleanupHolds(repoRoot: string, fail: Fail): Promise<void> {
	const scratch = mkdtempSync(join(tmpdir(), 'spernakit-fixture-controls-'));
	try {
		const malformed = join(scratch, 'malformed');
		mkdirSync(join(malformed, 'backend', 'src', 'config'), { recursive: true });
		writeFileSync(join(malformed, 'backend', 'src', 'config', 'defaults.json'), '{');
		await expectBootRefused(malformed, fail, 'slug read', {}, /^SyntaxError: JSON Parse/);

		const blocker = join(scratch, 'blocker');
		writeFileSync(blocker, 'x');
		const underFile = { configDir: join(blocker, 'config') };
		await expectBootRefused(repoRoot, fail, 'config load', underFile, /^Error ENOTDIR: /);

		const badJournal = join(scratch, 'bad-journal');
		mkdirSync(join(badJournal, 'backend', 'src', 'config'), { recursive: true });
		mkdirSync(join(badJournal, 'backend', 'drizzle', 'meta'), { recursive: true });
		copyFileSync(
			join(repoRoot, 'backend', 'src', 'config', 'defaults.json'),
			join(badJournal, 'backend', 'src', 'config', 'defaults.json'),
		);
		writeFileSync(join(badJournal, 'backend', 'drizzle', 'meta', '_journal.json'), '{');
		await expectBootRefused(badJournal, fail, 'migration', {}, /migration journal/);

		const lateFailure = { failAfterInit: true };
		await expectBootRefused(
			repoRoot,
			fail,
			'after init',
			lateFailure,
			/forced post-init failure$/,
		);
	} finally {
		rmSync(scratch, { force: true, recursive: true });
	}
}

/**
 * The checkout's config/ is refused as an override, directly, nested, through `..`, through a
 * junction to the checkout and, on Windows, in another case, while a scratch override still boots
 * (expectSecretsRoutingHolds).
 *
 * @param repoRoot - The repository root.
 * @param fail - The gate's failure collector.
 */
async function expectCheckoutConfigRefused(repoRoot: string, fail: Fail): Promise<void> {
	const refusal = /must not be the checkout's config\//;
	const spellings = [
		join(repoRoot, 'config'),
		join(repoRoot, 'config', 'nested'),
		`${join(repoRoot, 'scripts')}/../config`,
	];
	if (process.platform === 'win32') spellings.push(join(repoRoot, 'config').toUpperCase());
	const scratch = mkdtempSync(join(tmpdir(), 'spernakit-fixture-alias-'));
	const alias = join(scratch, 'checkout');
	try {
		symlinkSync(repoRoot, alias, 'junction');
		spellings.push(join(alias, 'config'));
		for (const configDir of spellings) {
			await expectBootRefused(
				repoRoot,
				fail,
				`checkout config ${configDir}`,
				{ configDir },
				refusal,
			);
		}
	} finally {
		// Unlink the junction itself before removing its parent, so nothing can follow it.
		if (existsSync(alias)) unlinkSync(alias);
		rmSync(scratch, { force: true, recursive: true });
	}
}

/**
 * Assert the fixture's own temp root is gone after a successful dispose: lstat must say ENOENT, so
 * a check that cannot look fails as unconfirmed instead of passing as absent.
 *
 * @param tmpDir - The root the fixture reported.
 * @param fail - The gate's failure collector.
 */
function expectRootRemoved(tmpDir: string, fail: Fail): void {
	const state = removalState(tmpDir);
	if (state !== 'gone')
		fail(`dispose must remove the fixture temp root, it is ${state}: ${tmpDir}`);
}

/**
 * Prove the split-secrets file is read from the OVERRIDDEN config directory, with generated
 * material only: a config whose oauth.github.clientSecretRef names a generated secret boots while
 * the matching secrets file sits in the override directory, and is refused for that missing file
 * without it. Boot and dispose are judged separately.
 *
 * @param repoRoot - The repository root, for its tracked defaults.
 * @param slug - The app slug the config and secrets file names are built from.
 * @param fail - The gate's failure collector.
 */
async function expectSecretsRoutingHolds(
	repoRoot: string,
	slug: string,
	fail: Fail,
): Promise<void> {
	const root = mkdtempSync(join(tmpdir(), 'spernakit-fixture-secrets-'));
	const configDir = join(root, 'config');
	try {
		mkdirSync(configDir, { recursive: true });
		const defaults = JSON.parse(
			readFileSync(join(repoRoot, 'backend', 'src', 'config', 'defaults.json'), 'utf8'),
		) as { oauth: { github: { clientSecretRef: string } } };
		defaults.oauth.github.clientSecretRef = 'probe.generatedSecret';
		writeFileSync(join(configDir, `${slug}.json`), `${JSON.stringify(defaults, null, '\t')}\n`);
		const generated = { probe: { generatedSecret: 'generated-not-a-real-secret' } };
		writeFileSync(
			join(configDir, `${slug}.secrets.json`),
			`${JSON.stringify(generated, null, '\t')}\n`,
		);
		let boot;
		try {
			boot = await startFixture(repoRoot, { configDir });
		} catch (err) {
			fail(
				`secrets routing: a ref must resolve from the override directory, got ${describeError(err)}`,
			);
		}
		if (boot) {
			try {
				await boot.dispose();
			} catch (err) {
				fail(
					`secrets routing: dispose after the resolving boot failed: ${describeError(err)}`,
				);
			}
		}

		rmSync(join(configDir, `${slug}.secrets.json`), { force: true });
		const missingSecrets = /references 1 secret\(s\) missing from .*\(file not present\)/;
		const dangling = { configDir, disposable: false };
		await expectBootRefused(repoRoot, fail, 'dangling secret ref', dangling, missingSecrets);
	} finally {
		rmSync(root, { force: true, recursive: true });
	}
}

/**
 * Prove the leak check itself. A root another process makes while a boot is failing is not this
 * run's leak; a root the failed boot leaves behind is, and the report names it.
 *
 * @param repoRoot - The repository root.
 * @param fail - The gate's failure collector.
 */
async function expectLeakCheckSeesOnlyItsOwn(repoRoot: string, fail: Fail): Promise<void> {
	const forced = { failAfterInit: true };
	const reason = /forced post-init failure$/;

	const beside: string[] = [];
	const boot = expectBootRefused(
		repoRoot,
		(message) => beside.push(message),
		'a foreign root',
		forced,
		reason,
	);
	// The boot has made its root by now and is still running, so this one appears in the middle.
	const foreign = mkdtempSync(join(tmpdir(), 'spernakit-auth-ordering-'));
	try {
		await boot;
	} finally {
		rmSync(foreign, { force: true, recursive: true });
	}
	if (beside.length > 0) fail(`another process's root is no leak, got: ${beside.join('; ')}`);

	const rootPrefix = ownRootPrefix();
	const reports: string[] = [];
	await expectBootRefused(
		repoRoot,
		(message) => reports.push(message),
		'a root left behind',
		{ ...forced, keepFailedRoot: true, rootPrefix },
		reason,
	);
	const left = rootsNamed(rootPrefix);
	for (const root of left) {
		const state = await removeTempRoot(join(tmpdir(), root));
		if (state !== 'gone') fail(`the control's own root ${root} was ${state}`);
	}
	const [report = ''] = reports;
	if (left.length !== 1 || reports.length !== 1 || !report.endsWith(`leaked: ${left[0] ?? ''}`)) {
		fail(
			`a root left behind must be reported by name, got: ${reports.join('; ') || 'nothing'}`,
		);
	}
}

export { captureProjectPaths, expectProjectPathsUntouched } from './project-path-metadata.ts';
export {
	expectCheckoutConfigRefused,
	expectFailureCleanupHolds,
	expectLeakCheckSeesOnlyItsOwn,
	expectRootRemoved,
	expectSecretsRoutingHolds,
};
