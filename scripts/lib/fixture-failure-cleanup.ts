/**
 * The isolation contract checks for the disposable auth fixture (auth-ordering-fixture.ts):
 * cleanup after a failed boot at each guarded step it can be made to fail at, the fixture's own
 * temp root gone after a normal run, split-secret routing proved from an overridden config
 * directory with generated material only, and the project's config/ and data/ paths unchanged,
 * compared from path metadata only, never from file contents.
 *
 * Metadata limitation, stated plainly: a session that cannot list the project config directory
 * captures absence, and absence before and after is UNVERIFIED, not proof that nothing changed.
 */
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { type FixtureOptions, startFixture } from './auth-ordering-fixture.ts';

type Fail = (message: string) => void;

/** Temp roots the fixture creates, by the prefix they all share. */
function fixtureRoots(): string[] {
	return readdirSync(tmpdir()).filter((entry) => entry.startsWith('spernakit-auth-ordering-'));
}

/**
 * Boot a disposable fixture that must fail, and assert the failure left nothing behind.
 *
 * @param repoRoot - The repository root handed to the fixture.
 * @param fail - The gate's failure collector.
 * @param options - What makes this boot fail.
 */
async function expectFailedBootCleansUp(
	repoRoot: string,
	fail: Fail,
	options: FixtureOptions,
): Promise<void> {
	const rootsBefore = fixtureRoots();
	const expectedCwd = process.cwd();
	let bootThrew = false;
	try {
		await startFixture(repoRoot, { disposable: true, ...options });
	} catch {
		bootThrew = true;
	}
	if (!bootThrew) fail('the fixture boot was expected to fail but succeeded');
	if (process.cwd() !== expectedCwd) {
		fail('a failed fixture boot must restore the original working directory');
	}
	const leaked = fixtureRoots().filter((entry) => !rootsBefore.includes(entry));
	if (leaked.length > 0) {
		fail(`a failed fixture boot must remove its own temp root, leaked: ${leaked.join(', ')}`);
	}
}

/**
 * Fail a boot at each guarded step it can be driven to fail at, and check each cleans up:
 * - the slug read, with a repository root whose defaults.json is malformed;
 * - the config load, with a config directory beneath a plain file;
 * - the migration, with a repository root that has valid defaults but no migrations;
 * - after the database and app exist (failAfterInit), the latest point, past seed and app.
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
		await expectFailedBootCleansUp(malformed, fail, {});

		const blocker = join(scratch, 'blocker');
		writeFileSync(blocker, 'x');
		await expectFailedBootCleansUp(repoRoot, fail, { configDir: join(blocker, 'config') });

		const noMigrations = join(scratch, 'no-migrations');
		mkdirSync(join(noMigrations, 'backend', 'src', 'config'), { recursive: true });
		copyFileSync(
			join(repoRoot, 'backend', 'src', 'config', 'defaults.json'),
			join(noMigrations, 'backend', 'src', 'config', 'defaults.json'),
		);
		await expectFailedBootCleansUp(noMigrations, fail, {});

		await expectFailedBootCleansUp(repoRoot, fail, { failAfterInit: true });
	} finally {
		rmSync(scratch, { force: true, recursive: true });
	}
}

/**
 * Assert the fixture's own temp root is gone after a successful dispose.
 *
 * @param tmpDir - The root the fixture reported.
 * @param fail - The gate's failure collector.
 */
function expectRootRemoved(tmpDir: string, fail: Fail): void {
	if (existsSync(tmpDir)) fail(`dispose must remove the fixture temp root: ${tmpDir}`);
}

/**
 * Prove the split-secrets file is read from the OVERRIDDEN config directory, with generated
 * material only: a config whose oauth.github.clientSecretRef names a generated secret boots while
 * the matching secrets file sits in the override directory, and is refused without it.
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
		try {
			const boot = await startFixture(repoRoot, { configDir });
			await boot.dispose();
		} catch {
			fail('a config ref must resolve when its secrets file sits in the override directory');
		}

		rmSync(join(configDir, `${slug}.secrets.json`), { force: true });
		let refused = false;
		try {
			const retry = await startFixture(repoRoot, { configDir });
			await retry.dispose();
		} catch {
			refused = true;
		}
		if (!refused) fail('a dangling config ref must be refused without a secrets file');
	} finally {
		rmSync(root, { force: true, recursive: true });
	}
}

/** Path-level metadata for one file: size and modification time, no contents. */
interface FileFacts {
	readonly mtimeMs: number;
	readonly size: number;
}

/** Metadata for the project paths the fixture must never touch. */
interface ProjectPathMetadata {
	readonly config: Record<string, FileFacts> | undefined;
	readonly data: Record<string, FileFacts> | undefined;
}

/** SQLite files a running dev server may legitimately write; the data/ check leaves them out. */
const DATABASE_FILE = /\.db(?:-wal|-shm|-journal)?$/;

/**
 * Names, sizes and mtimes of the files directly in `dir`, or undefined when it cannot be listed.
 *
 * @param dir - The directory to describe.
 * @param skip - Names to leave out.
 */
function describeFiles(dir: string, skip?: RegExp): Record<string, FileFacts> | undefined {
	let names: string[];
	try {
		names = readdirSync(dir);
	} catch {
		return undefined;
	}
	const facts: Record<string, FileFacts> = {};
	for (const name of names) {
		if (skip?.test(name)) continue;
		try {
			const stats = statSync(join(dir, name));
			if (stats.isFile()) facts[name] = { mtimeMs: stats.mtimeMs, size: stats.size };
		} catch {
			// A file removed between the listing and the stat is simply not described.
		}
	}
	return facts;
}

/**
 * Capture the project config/ directory and the non-database files in data/, metadata only.
 *
 * @param repoRoot - The repository root.
 * @returns What the later comparison checks against.
 */
function captureProjectPaths(repoRoot: string): ProjectPathMetadata {
	return {
		config: describeFiles(join(repoRoot, 'config')),
		data: describeFiles(join(repoRoot, 'data'), DATABASE_FILE),
	};
}

/** Report every added, removed or changed entry between two descriptions of one directory. */
function compareFiles(
	label: string,
	before: Record<string, FileFacts> | undefined,
	after: Record<string, FileFacts> | undefined,
	fail: Fail,
): void {
	if ((before === undefined) !== (after === undefined)) {
		fail(`the project ${label} directory's presence changed during the run`);
		return;
	}
	const names = new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})]);
	for (const name of [...names].sort()) {
		const was = before?.[name];
		const now = after?.[name];
		if (was?.mtimeMs !== now?.mtimeMs || was?.size !== now?.size) {
			fail(`project ${label}/${name} was added, removed or changed during the run`);
		}
	}
}

/**
 * Assert the project paths are metadata-identical to the captured state. Reading file contents is
 * deliberately not part of this check.
 *
 * @param before - The capture taken before the run.
 * @param repoRoot - The repository root.
 * @param fail - The gate's failure collector.
 */
function expectProjectPathsUntouched(
	before: ProjectPathMetadata,
	repoRoot: string,
	fail: Fail,
): void {
	const after = captureProjectPaths(repoRoot);
	compareFiles('config', before.config, after.config, fail);
	compareFiles('data', before.data, after.data, fail);
}

export {
	captureProjectPaths,
	expectFailureCleanupHolds,
	expectProjectPathsUntouched,
	expectRootRemoved,
	expectSecretsRoutingHolds,
	type FileFacts,
	type ProjectPathMetadata,
};
