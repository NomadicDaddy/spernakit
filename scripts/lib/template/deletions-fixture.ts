/**
 * The fixture harness for `scripts/test-template-deletions.ts`.
 *
 * The blind spot this covers was never in the set arithmetic — it was in the fact that nothing ever
 * performed it, so a unit test of `detectRetainedDeletions` would have passed on the day the bug
 * shipped. The assertions therefore grade the real CLI on its exit code and output, which means they
 * need a real template repo with two real tags and a real app directory pointed at it. That setup
 * lives here so the test file holds assertions rather than scaffolding.
 *
 * Fixtures are built under `<repo>/tmp/`, which is gitignored, so a crashed run leaves nothing
 * tracked. Callers must invoke `cleanup()` in a `finally`.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export const REMOVED_FILE = 'backend/src/routes/auth/mfa-rate-limit.ts';
export const KEPT_FILE = 'backend/src/utils/keep.ts';
export const MANIFEST = 'scripts/template-manifest.json';
/** Scaffold-mapped: `scaffolding/.prettierignore` in the template, `.prettierignore` in the app. */
export const REMOVED_SCAFFOLD = '.prettierignore';
export const APP_ONLY_FILE = 'frontend/src/pages/AppOnly.tsx';
/** Init-excluded (template-only) at every tag; its history has two blobs before v9.0.0. */
export const WITHHELD_FILE = 'scripts/check-fleet-manifest.ts';
/** The blob WITHHELD_FILE had before v9.0.0: what a never-refreshed app copy still holds. */
export const WITHHELD_HISTORICAL = 'export const fleetCheck = 1;\n';
/** Init-excluded too, but first shipped at v9.1.0, so the recorded v9.0.0 never had it. */
export const WITHHELD_ADDED_LATER = 'scripts/test-init-lockfile-branding.ts';
/** WITHHELD_ADDED_LATER's content at v9.1.0. */
export const WITHHELD_ADDED_CONTENT = 'export const brandingCheck = 1;\n';

/** Template contents at v9.0.0, keyed by their path IN THE TEMPLATE. */
export const TEMPLATE_CONTENTS: Readonly<Record<string, string>> = {
	[KEPT_FILE]: 'export const keep = true;\n',
	[MANIFEST]: '{"branded": [], "infrastructure": []}\n',
	[REMOVED_FILE]: 'export const mfaRateLimit = 5;\n',
	'scaffolding/.gitignore': 'node_modules/\n',
	'scaffolding/.prettierignore': 'dist/\n',
	[WITHHELD_FILE]: 'export const fleetCheck = 2;\n',
};

export interface DriftRun {
	exitCode: number;
	output: string;
}

export interface DeletionFixture {
	cleanup: () => void;
	/** Add both delivered hooks with executable Git index modes. */
	deliverHooks: () => void;
	/** Delete an app-relative path. */
	remove: (relPath: string) => void;
	/** Restore an app path to the template's v9.0.0 bytes. */
	restore: (appPath: string, templatePath?: string) => void;
	/** Run the real drift CLI from inside the fixture app. */
	runDrift: (args: string[], env?: Record<string, string>) => DriftRun;
	/** Change the fixture app's actual Git hook configuration. */
	setHooksPath: (value: string) => void;
	/** Write an app-relative path. */
	write: (relPath: string, content: string) => void;
}

function writeFile(root: string, relPath: string, content: string): void {
	const full = join(root, relPath);
	mkdirSync(dirname(full), { recursive: true });
	writeFileSync(full, content, 'utf-8');
}

/**
 * Build a template repo tagged v9.0.0 and v9.1.0, plus an app scaffolded from v9.0.0.
 *
 * v9.1.0 drops one ordinary file and one scaffold-mapped file, and adds a template-only script. The
 * app is byte-identical to v9.0.0's app-facing files, so ordinary drift is zero and any non-zero
 * exit is attributable to the deletion check alone; it also carries two app-authored files at paths
 * no template tag has ever shipped. It starts without the template-only scripts, which section 10
 * of the test writes in.
 */
export function createDeletionFixture(repoRoot: string): DeletionFixture {
	const driftScript = join(repoRoot, 'scripts', 'check-template-drift.ts');
	const fixtureParent = join(repoRoot, 'tmp');
	mkdirSync(fixtureParent, { recursive: true });
	const fixtureRoot = mkdtempSync(join(fixtureParent, 'template-deletions-'));
	const templateDir = join(fixtureRoot, 'template');
	const appDir = join(fixtureRoot, 'app');

	const git = (...args: string[]): void => {
		const result = Bun.spawnSync(
			['git', '-C', templateDir, '-c', 'user.email=t@t', '-c', 'user.name=t', ...args],
			{ stderr: 'pipe', stdout: 'pipe', windowsHide: true },
		);
		if (result.exitCode !== 0) {
			throw new Error(`git ${args.join(' ')} failed: ${result.stderr.toString().trim()}`);
		}
	};

	mkdirSync(templateDir, { recursive: true });
	git('init', '-b', 'main');
	writeFile(templateDir, WITHHELD_FILE, WITHHELD_HISTORICAL);
	git('add', '-A');
	git('commit', '-m', 'before v9.0.0');
	for (const [relPath, content] of Object.entries(TEMPLATE_CONTENTS)) {
		writeFile(templateDir, relPath, content);
	}
	git('add', '-A');
	git('commit', '-m', 'v9.0.0');
	git('tag', 'v9.0.0');

	rmSync(join(templateDir, REMOVED_FILE));
	rmSync(join(templateDir, 'scaffolding/.prettierignore'));
	writeFile(templateDir, WITHHELD_ADDED_LATER, WITHHELD_ADDED_CONTENT);
	git('add', '-A');
	git('commit', '-m', 'v9.1.0');
	git('tag', 'v9.1.0');

	const write = (relPath: string, content: string): void => writeFile(appDir, relPath, content);
	const restore = (appPath: string, templatePath = appPath): void =>
		write(appPath, TEMPLATE_CONTENTS[templatePath] ?? '');

	restore(KEPT_FILE);
	restore(MANIFEST);
	restore(REMOVED_FILE);
	restore('.gitignore', 'scaffolding/.gitignore');
	restore(REMOVED_SCAFFOLD, 'scaffolding/.prettierignore');
	write('package.json', '{"name": "fixture-app", "spernakit_version": "9.0.0"}\n');
	write(APP_ONLY_FILE, 'export const AppOnly = () => null;\n');
	const appGit = (...args: string[]): void => {
		const result = Bun.spawnSync(['git', '-C', appDir, ...args], {
			stderr: 'pipe',
			stdout: 'pipe',
			windowsHide: true,
		});
		if (result.exitCode !== 0) {
			throw new Error(`app git ${args.join(' ')} failed: ${result.stderr.toString().trim()}`);
		}
	};
	appGit('init', '-b', 'main');
	const setHooksPath = (value: string): void => appGit('config', 'core.hooksPath', value);
	setHooksPath('scripts/smokestack/hooks');
	// Branding resolution loads (and would otherwise auto-create) config/{slug}.json. Supplying it
	// keeps the fixture from generating fresh keys on every run. config/ is drift-excluded, so this
	// file never enters either comparison.
	write(
		'config/fixture-app.json',
		JSON.stringify({
			app: { description: 'Fixture', name: 'Fixture App', slug: 'fixture-app' },
			server: { backendPort: 3331, frontendPort: 3330 },
		}),
	);

	return {
		cleanup: (): void => rmSync(fixtureRoot, { force: true, recursive: true }),
		deliverHooks: (): void => {
			const hooks = ['pre-commit', 'pre-push'].map(
				(name) => `scripts/smokestack/hooks/${name}`,
			);
			for (const hook of hooks) write(hook, '#!/bin/sh\nexit 0\n');
			appGit('add', '--', ...hooks);
			appGit('update-index', '--chmod=+x', '--', ...hooks);
		},
		remove: (relPath): void => rmSync(join(appDir, relPath)),
		restore,
		/**
		 * APP_SLUG is supplied because branding resolution exits the process outright when it
		 * cannot name the app. No fixture file is branded, so the value never affects a
		 * comparison — it only gets the checker past that precondition.
		 */
		runDrift: (args, env = {}): DriftRun => {
			const result = Bun.spawnSync(['bun', driftScript, '--template', templateDir, ...args], {
				cwd: appDir,
				// Runs the real drift CLI against a fixture app; it needs the developer toolchain
				// environment to reach `git`, and only APP_SLUG is fixture-specific.
				env: { ...process.env, APP_SLUG: 'fixture-app', ...env }, // allow-env-spread-policy
				stderr: 'pipe',
				stdout: 'pipe',
			});
			return {
				exitCode: result.exitCode ?? 1,
				output: `${result.stdout.toString()}${result.stderr.toString()}`,
			};
		},
		setHooksPath,
		write,
	};
}
