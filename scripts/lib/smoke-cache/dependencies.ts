/**
 * Step dependency configurations for the smoke test cache.
 *
 * Maps each QC step to the file globs, exclusions, and outputs that determine
 * whether the step can be skipped on an unchanged tree.
 *
 * The map itself lives in cohesive modules for project-invariant guards, checks of the gate
 * itself, feature-integration checks, application regression gates split by whether the gate drives the server, the page, or
 * a workspace, and compile/format/build steps, because a single literal outgrew the 300-line
 * modularity gate. This module is the facade the cache and the smoke runner consume.
 */

import { CHECK_STEP_DEPENDENCIES } from './steps-checks.ts';
import { GATE_STEP_DEPENDENCIES } from './steps-gates.ts';
import { INTEGRATION_STEP_DEPENDENCIES } from './steps-integration.ts';
import { METADATA_STEP_DEPENDENCIES } from './steps-metadata.ts';
import { AUTH_REGRESSION_STEP_DEPENDENCIES } from './steps-regressions-auth.ts';
import { BROWSER_REGRESSION_STEP_DEPENDENCIES } from './steps-regressions-browser.ts';
import { WORKSPACE_REGRESSION_STEP_DEPENDENCIES } from './steps-regressions-workspace.ts';
import { REGRESSION_STEP_DEPENDENCIES } from './steps-regressions.ts';
import { REMEDIATION_STEP_DEPENDENCIES } from './steps-remediations.ts';
import { SELF_TEST_STEP_DEPENDENCIES } from './steps-selftests.ts';
import { TOOLCHAIN_STEP_DEPENDENCIES } from './steps-toolchain.ts';
import { type StepDependencies } from './types.ts';

export const UNCACHEABLE_STEPS = new Set([
	// It reads `.aidd/audit-reports/`, and `/.aidd/` is gitignored here. Every input is untracked, so
	// a hash of this tree answers "did a tracked file change" while a report appears, changes, or is
	// removed without moving that hash at all. Its other input is the wall clock, which no glob can
	// name.
	'check:audit-artifact-hygiene',
	// It follows every cached qc step's command to the files that step runs, wherever they are, so
	// its inputs are the whole tree. Only smokestack's git inventory can key that honestly, and the
	// active runner does so from its smokestack.json cache block, so it always runs here.
	'check:cached-step-entries',
	'check:drift',
	'check:fleet-manifest',
	'check:fresh-release',
	// Installed icon files can change independently of tracked source and the lockfile.
	'check:lucide-imports',
	// Its inputs are up to 32 sibling checkouts, not this tree. Hashing this repository's files
	// answers "did the owner change", never "did a target drift" — and a target drifting is the only
	// thing it checks. A cached pass here would be the presence-over-content failure it exists to
	// catch, reproduced in the gate itself.
	'check:shared-core',
	// Half its input is a git tag in the sibling template checkout, which no local glob can name.
	// The comparison itself is pinned to the app's own declared version and a published tag is never
	// moved, so a cached pass over unchanged files would usually still be true. What breaks it is the
	// skip path: an app whose template tag is not fetched yet skips and exits 0, the cache records
	// that as a pass, and the finding stays hidden after the tag arrives even though nothing in the
	// app changed. That is the silent short runbook this gate exists to catch, so it always runs.
	// In spernakit itself it skips immediately and costs nothing.
	'check:smoke-steps',
	// Its inputs are the sibling spernakit checkout's `.aidd/`, not this tree — the same reason
	// `check:drift` cannot be cached. A local hash would report "unchanged" across a template bump.
	'check:template-features',
	// It records the managed browser's runtime, which no file in the tree names, and it is the
	// regression suite's own cache input, so it must describe this machine every run.
	'regression:fingerprint',
	// What it reports is the registry's advisory database, which changes with no commit here: a
	// replay keyed on bun.lock would hide every advisory published since the last lockfile change,
	// which is the gap the step exists to close. One `bun audit` call, so it always runs.
	'report:advisories',
	'test:aidd-format',
	// Seeds a throwaway database and runs the real alert path; a second or two, so it always runs.
	'test:alert-cooldown',
	// What it proves untouched is the gitignored config/ and data/ and the system temp folder, which
	// no tracked glob names: a cached pass would claim isolation it never observed. It always runs.
	'test:auth-fixture-isolation',
	// Boots the app on a throwaway database for one refused restore; about a second, so it always runs.
	'test:backup-route-contract',
	// Migrates a throwaway database and runs real backups, restores and a key rotation; a few
	// seconds, so it always runs.
	'test:backup-staging',
	// Drives the installed browser, which no file in the tree names; a few seconds.
	'test:crawl-rules',
	// Runs the real deployer into temp roots without Docker; under a second, so it always runs.
	'test:deploy-local-prod-config',
	// It initializes an app from the live HEAD tree and typechecks it with the documented route
	// extension applied, so every template file is an input, as for test:init-exclusions. About
	// ten seconds, so it always runs.
	'test:domain-route-aggregator',
	// Seeds throwaway databases, also in a process of its own; about four seconds, so it always runs.
	'test:first-sign-ins',
	'test:fleet-manifest',
	// It imports the release-notes and sync-plan tools whole and reads the release workflow, so its
	// inputs are most of `scripts/`. It runs in a fraction of a second; a cache would save nothing.
	'test:fresh-release',
	// It initializes from the live HEAD tree, so every template file is an input; only a full-tree
	// hash would be honest, and the copy itself is the cost the cache would need to skip.
	'test:init-exclusions',
	// Exercises the installed Vite plugin and icon checker; cheap enough to run every time.
	'test:lucide-names',
	// Temp-root SQLite fixtures for both migration runners; under a second, so it always runs.
	'test:migration-runner-safety',
	// Migrates a throwaway database and broadcasts to 201 people; about a second, so it always runs.
	'test:notification-broadcast-atomicity',
	// It drives the built app end to end, so its inputs are every tracked file plus the build output
	// and the browser fingerprint. Only smokestack's git inventory can key that honestly; a glob list
	// here would replay a pass after a change it does not name.
	'test:regression-suite',
	// Selects from the real config and runs two fixture steps; about a second, so it always runs.
	'test:run-tests',
	// Asks the active runner's collector about fourteen steps' keys; about four seconds, so it always
	// runs here. The active runner keys it from its smokestack.json cache block.
	'test:runtime-cache-inputs',
	// Starts the real scheduler on a throwaway database with dummy tasks; about a second.
	'test:scheduler-catch-up',
	// Migrates a throwaway database and runs real scheduled backups and vacuums through the
	// scheduler; a second or two, so it always runs.
	'test:scheduler-maintenance-failure',
	// Both start on a throwaway database, in process; a few seconds, so they always run.
	'test:scheduler-run-history',
	'test:scheduler-task-changes',
	// Small seed-security fixtures always run; the rerun test also starts a disposable process.
	'test:seed-credentials-never-logged',
	'test:seed-rerun-honesty',
	// Drives the CSS fallback-strip Vite plugin on fixture strings; well under a second, so it always
	// runs.
	'test:strip-css-fallbacks',
	// Seeds a throwaway database and deletes real workspaces; about a second, so it always runs.
	'test:workspace-deleted-hook',
	// Builds a throwaway repository and worktree and runs git hooks in both; a second or two, so it
	// always runs.
	'test:worktree-hooks-path',
]);

export const STEP_DEPENDENCIES: Record<string, StepDependencies> = {
	...BROWSER_REGRESSION_STEP_DEPENDENCIES,
	...AUTH_REGRESSION_STEP_DEPENDENCIES,
	...CHECK_STEP_DEPENDENCIES,
	...GATE_STEP_DEPENDENCIES,
	...INTEGRATION_STEP_DEPENDENCIES,
	...METADATA_STEP_DEPENDENCIES,
	...REMEDIATION_STEP_DEPENDENCIES,
	...REGRESSION_STEP_DEPENDENCIES,
	...SELF_TEST_STEP_DEPENDENCIES,
	...TOOLCHAIN_STEP_DEPENDENCIES,
	...WORKSPACE_REGRESSION_STEP_DEPENDENCIES,
};

export function isCacheableStep(step: string): boolean {
	return step in STEP_DEPENDENCIES;
}

export function isKnownSmokeCacheStep(step: string): boolean {
	return isCacheableStep(step) || UNCACHEABLE_STEPS.has(step);
}
