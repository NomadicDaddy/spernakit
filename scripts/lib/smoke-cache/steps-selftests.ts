/**
 * Cache dependencies for the `test:*` self-tests: the bespoke assertion scripts that drive one of
 * this repository's own tools against a fixture and assert on its real output.
 *
 * Their inputs are a fixed, enumerable set of source files, which is what makes them cacheable at
 * all. Split from `steps-checks.ts` to keep each map inside the 300-line modularity gate;
 * `dependencies.ts` merges them into the single map the cache consumes.
 */

import { COMMON_EXCLUDES } from './globs.ts';
import { type StepDependencies } from './types.ts';

export const SELF_TEST_STEP_DEPENDENCIES: Record<string, StepDependencies> = {
	'test:backup-compression': {
		// The branding lib is an input because the test also pins the backup HKDF info string
		// against the drift tooling's normalizer, which runs over the encryption service.
		excludes: COMMON_EXCLUDES,
		globs: [
			'backend/src/services/backup/backupCompressionService.ts',
			'backend/src/services/backup/backupEncryptionService.ts',
			'scripts/lib/template/*.ts',
			'scripts/test-backup-compression.ts',
		],
	},
	'test:bundle-budget': {
		// The classifier is an input because the test also pins the budget file's drift/init
		// classification, not just the budget evaluator's behavior.
		excludes: COMMON_EXCLUDES,
		globs: [
			'backend/src/config/defaults.json',
			'scripts/bundle-budget.json',
			'scripts/critical-path-budget.json',
			'scripts/lib/bundle-budget.ts',
			'scripts/lib/template/classify.ts',
			'scripts/test-bundle-budget.ts',
		],
	},
	'test:crawl-credentials': {
		// The tracked config files are inputs because the test also pins them as credential-free,
		// not just the resolver's behavior.
		excludes: COMMON_EXCLUDES,
		globs: [
			'backend/src/config/defaults.json',
			'backend/src/utils/auth/passwordGenerator.ts',
			'config/example.json',
			'scripts/crawltest-config.ts',
			'scripts/test-crawl-credentials.ts',
		],
	},
	// Runs the real crawler and reporter with in-memory stand-ins for the browser seams, so every
	// crawltest module it loads is an input.
	'test:crawltest-empty-crawl': {
		excludes: COMMON_EXCLUDES,
		globs: [
			'frontend/src/lib/routePath.ts',
			'scripts/crawltest-*.ts',
			'scripts/lib/crawl-report*.ts',
			'scripts/lib/release-*.ts',
			'scripts/test-crawltest-empty-crawl.ts',
		],
	},
	// Issues email-change and reset links, changes the password or email, then uses the links.
	'test:credential-change-cancels-links': {
		excludes: COMMON_EXCLUDES,
		globs: [
			'backend/drizzle/**',
			'backend/src/**',
			'scripts/lib/temp-db-app.ts',
			'scripts/lib/test-auth-keys.ts',
			'scripts/test-credential-change-cancels-links.ts',
		],
	},
	'test:critical-path-budget': {
		// The classifier is an input because the test also pins the budget file's drift/init
		// classification, not just the budget evaluator's behavior.
		excludes: COMMON_EXCLUDES,
		globs: [
			'scripts/critical-path-budget.json',
			'scripts/lib/compiler-output.ts',
			'scripts/lib/critical-path-budget.ts',
			'scripts/lib/template/classify.ts',
			'scripts/test-critical-path-budget.ts',
		],
	},
	'test:fleet-manifest-sync': {
		// The test drives both fleet CLIs against a self-contained two-app fixture, so the reader,
		// the validator, and the writer are all inputs. Unlike `test:fleet-manifest` it never reads
		// the real fleet, which is what makes it cacheable.
		excludes: COMMON_EXCLUDES,
		globs: [
			'scripts/check-fleet-manifest.ts',
			'scripts/lib/fleet/*.ts',
			'scripts/lib/skip-report.ts',
			'scripts/read-fleet-manifest.ps1',
			'scripts/sync-fleet-manifest.ts',
			'scripts/test-fleet-manifest-sync.ts',
		],
	},
	// The gate's parser, the synthetic reports the test feeds it, and the whole smoke-cache
	// dependency map, because the test also asserts the gate's cache entry covers its inputs: a
	// change to that map alone must rerun the test that checks it.
	'test:function-size-gate': {
		excludes: COMMON_EXCLUDES,
		globs: [
			'scripts/check-function-size.ts',
			'scripts/function-size-baseline.json',
			'scripts/lib/smoke-cache/**/*.ts',
			'scripts/test-function-size-gate.ts',
		],
	},
	'test:gate-conventions': {
		// The gate and its rule library are the inputs; the fixture the test writes is created and
		// deleted inside the run, so it can never be a cache input.
		excludes: COMMON_EXCLUDES,
		globs: [
			'package.json',
			'scripts/smokestack/check-gate-conventions.ts',
			'scripts/smokestack/lib/gate/**/*.ts',
			'scripts/smokestack/test-gate-conventions.ts',
		],
	},
	'test:gate-scripts': {
		// The mapping table, the drift normalizer that reads it, the setup consumer whose
		// rewrite-before-prune order it pins, and that consumer's own imports (commandFileReferences
		// and the json-files writer) all decide the verdict (v3.47.6; Morticia #16625).
		excludes: COMMON_EXCLUDES,
		globs: [
			'Dockerfile',
			'backend/package.json',
			'frontend/package.json',
			'package.json',
			'scripts/smokestack/smokestack.json',
			'scripts/smokestack/check-script-targets.ts',
			'scripts/lib/gate-scripts.ts',
			'scripts/lib/setup/file-updates.ts',
			'scripts/lib/setup/json-files.ts',
			'scripts/lib/template/branding-normalizers.ts',
			'scripts/lib/template/text.ts',
			'scripts/test-gate-scripts.ts',
		],
	},
	'test:gate-skip-reports': {
		// The test runs eleven template gates and two copies, whose imports reach across scripts/lib.
		// smoke.json's templateOnly flags decide which of them a derived app leaves out.
		excludes: COMMON_EXCLUDES,
		globs: [
			'backend/src/config/configUtils.ts',
			'package.json',
			'scripts/**/*.ts',
			'scripts/smoke.json',
		],
	},
	'test:gates-wired': {
		excludes: COMMON_EXCLUDES,
		globs: [
			'scripts/check-gates-wired.ts',
			'scripts/smokestack/lib/smokestack/config.ts',
			'scripts/test-gates-wired.ts',
		],
	},
	'test:lost-lines': {
		// The test drives the real CLI against a purpose-built template/app pair of git repos, so the
		// whole drift library is an input: the audit reaches classify.ts for scaffold mapping and
		// exclusion, and repo.ts for template resolution.
		excludes: COMMON_EXCLUDES,
		globs: [
			'scripts/audit-lost-lines.ts',
			'scripts/lib/template/*.ts',
			'scripts/test-lost-lines.ts',
		],
	},
	// Drives the real override CLI against the same two-tag fixture, so the drift library is an input.
	'test:override-ahead-expiry': {
		excludes: COMMON_EXCLUDES,
		globs: [
			'scripts/check-override-deltas.ts',
			'scripts/lib/skip-report.ts',
			'scripts/lib/template/*.ts',
			'scripts/test-override-ahead-expiry.ts',
		],
	},
	'test:override-deltas': {
		// The test drives the real CLI against a two-tag git fixture, so the whole drift library is an
		// input: overrides.ts parses the entries, classify.ts decides branding and security relevance,
		// text.ts performs the line comparison, and repo.ts reads the target version.
		excludes: COMMON_EXCLUDES,
		globs: [
			'scripts/check-override-deltas.ts',
			'scripts/lib/skip-report.ts',
			'scripts/lib/template/*.ts',
			'scripts/test-override-deltas.ts',
		],
	},
	// Runs resetPassword against a migrated temp database, so its world is the migrations, all
	// backend source the reset path reaches, the auth-key helper and the gate itself.
	'test:password-reset-consumption': {
		excludes: COMMON_EXCLUDES,
		globs: [
			'backend/drizzle/**',
			'backend/src/**',
			'scripts/lib/test-auth-keys.ts',
			'scripts/test-password-reset-consumption.ts',
		],
	},
	'test:regression-suite-parser': {
		excludes: COMMON_EXCLUDES,
		globs: [
			'scripts/lib/regression/*.ts',
			'scripts/lib/template/exclusions.ts',
			'scripts/test-regression-suite-parser.ts',
		],
	},
	'test:security-fixes': {
		// The v2 signing scheme and the reset consumption race (v3.47.6): every module the
		// test imports and the fixes lean on, plus the migrations it applies, decide the
		// verdict - kept identical to the template runner's smokestack.json inputs.
		excludes: COMMON_EXCLUDES,
		globs: [
			'backend/drizzle/*.sql',
			'backend/src/config/configLoader.ts',
			'backend/src/constants/auth.ts',
			'backend/src/db/autoMigrate.ts',
			'backend/src/db/index.ts',
			'backend/src/db/schema/apiKeyNonces.ts',
			'backend/src/db/schema/users.ts',
			'backend/src/plugins/authRequest.ts',
			'backend/src/services/api-key/apiKeyManagement.ts',
			'backend/src/services/apiKeySignatureService.ts',
			'backend/src/services/auth/authCore.ts',
			'backend/src/services/auth/authPasswordReset.ts',
			'backend/src/services/auth/authPasswordResetConsume.ts',
			'backend/src/utils/auth/refreshSessions.ts',
			'backend/src/utils/auth/tokenBlacklist.ts',
			'backend/src/utils/errorResponse.ts',
			'backend/src/utils/logger.ts',
			'scripts/lib/test-auth-keys.ts',
			'scripts/test-security-fixes.ts',
		],
	},
	'test:smoke-cache-status': {
		excludes: COMMON_EXCLUDES,
		globs: [
			'scripts/lib/smoke-cache/**/*.ts',
			'scripts/smoke-cache.ts',
			'scripts/smoke.json',
			'scripts/lib/smoke-cache/file-store.ts',
			'scripts/lib/test-auth-keys.ts',
			'scripts/test-smoke-cache-status.ts',
		],
	},
	'test:smoke-docs-app-steps': {
		excludes: COMMON_EXCLUDES,
		globs: [
			'scripts/lib/smoke-docs/app-steps.ts',
			'scripts/smokestack/lib/smokestack/config.ts',
			'scripts/sync-smoke-docs.ts',
			'scripts/test-smoke-docs-app-steps.ts',
		],
	},
	'test:smoke-failure-policy': {
		excludes: COMMON_EXCLUDES,
		globs: [
			'scripts/lib/smoke/failure-policy.ts',
			'scripts/smoke.ts',
			'scripts/test-smoke-failure-policy.ts',
		],
	},
	'test:smoke-steps': {
		// The test drives the real CLI against a two-tag git fixture and then against a copy of a
		// sibling app's runbook, so the comparison library, the reporter, the fixture builder and the
		// real-app harness are all inputs, plus repo.ts for the version and tag lookup. The sibling
		// checkouts are not inputs: the proof reads them but asserts about this repository's code, and
		// it skips rather than fails when no usable sibling is present.
		excludes: COMMON_EXCLUDES,
		globs: [
			'scripts/check-smoke-steps.ts',
			'scripts/lib/skip-report.ts',
			'scripts/lib/smoke-steps/*.ts',
			'scripts/lib/template/exit-signal.ts',
			'scripts/lib/template/repo.ts',
			'scripts/test-smoke-steps.ts',
		],
	},
	'test:template-drift': {
		// The test drives the real CLI against a two-tag git fixture, so the whole drift library is
		// an input: classification, normalization, overrides and reporting all decide the verdict.
		excludes: COMMON_EXCLUDES,
		globs: [
			'scripts/check-template-drift.ts',
			'scripts/lib/gate-scripts.ts',
			'scripts/lib/skip-report.ts',
			'scripts/lib/template/*.ts',
			'scripts/smokestack/check-script-targets.ts',
			'scripts/template-shared.ts',
			'scripts/test-template-deletions.ts',
			'scripts/test-template-drift.ts',
			'scripts/test-template-owner-exclusions.ts',
		],
	},
};
