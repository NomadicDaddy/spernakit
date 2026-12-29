/** Cache inputs for the focused template remediations landed together in September 2026. */
import { COMMON_EXCLUDES } from './globs.ts';
import { type StepDependencies } from './types.ts';

export const REMEDIATION_STEP_DEPENDENCIES: Record<string, StepDependencies> = {
	// Imports configSecrets.ts, which reaches the config logger and the log redaction modules, and
	// repairs fixtures through secretPermissions.ts, so the whole backend source tree is the input.
	'test:acl-child-environment': {
		excludes: COMMON_EXCLUDES,
		globs: [
			'backend/src/**',
			'scripts/lib/acl-hardening-cases.ts',
			'scripts/test-acl-child-environment.ts',
		],
	},
	// In-process temp-DB gate over the admin password service, with the mail sender substituted.
	'test:admin-reset-email': {
		excludes: COMMON_EXCLUDES,
		globs: ['backend/drizzle/**', 'backend/src/**', 'scripts/test-admin-reset-email.ts'],
	},
	'test:audit-plugin-lifecycle': {
		excludes: COMMON_EXCLUDES,
		globs: ['backend/src/plugins/audit.ts', 'scripts/test-audit-plugin-lifecycle.ts'],
	},
	// Writes real rows through auditService.log into a migrated temp database and reads them back,
	// so its world is the migrations, the backend sources, the temp-database helper and the gate.
	'test:audit-secret-redaction': {
		excludes: COMMON_EXCLUDES,
		globs: [
			'backend/drizzle/**',
			'backend/src/**',
			'scripts/lib/isolated-config.ts',
			'scripts/lib/temp-db-app.ts',
			'scripts/test-audit-secret-redaction.ts',
		],
	},
	'test:child-output-redaction': {
		excludes: COMMON_EXCLUDES,
		globs: [
			'scripts/dev-with-logs.ts',
			'scripts/lib/process/dev-log-rotation.ts',
			'scripts/lib/process/scrubbed-child.ts',
			'scripts/lib/process/secret-scrubber.ts',
			'scripts/lib/process/spawn-background.ts',
			'scripts/test-child-output-redaction.ts',
		],
	},
	'test:claim-app-license': {
		excludes: COMMON_EXCLUDES,
		globs: [
			'scripts/lib/setup/json-files.ts',
			'scripts/lib/setup/license-materials.ts',
			'scripts/test-claim-app-license.ts',
		],
	},
	// Calls the pure redaction functions directly; redaction.ts imports nothing.
	// Runs the two scripts that write new keys, on temporary directories; both reach the whole backend
	// source tree through secretPermissions.ts.
	'test:config-key-files': {
		excludes: COMMON_EXCLUDES,
		globs: [
			'backend/src/**',
			'scripts/bootstrap-config.ts',
			'scripts/generate-keys.ts',
			'scripts/lib/app-config-types.ts',
			'scripts/lib/crypto-keys.ts',
			'scripts/lib/key-groups.ts',
			'scripts/lib/owner-only.ts',
			'scripts/load-json-config.ts',
			'scripts/test-config-key-files.ts',
		],
	},
	'test:db-admin-redaction': {
		excludes: COMMON_EXCLUDES,
		globs: [
			'backend/src/services/database-admin/redaction.ts',
			'scripts/test-db-admin-redaction.ts',
		],
	},
	'test:field-encryption-rotation': {
		excludes: COMMON_EXCLUDES,
		globs: [
			'backend/drizzle/**',
			'backend/src/config/**',
			'backend/src/db/schema/**',
			'backend/src/services/fieldEncryptionRotationService.ts',
			'backend/src/utils/encryption.ts',
			'scripts/test-field-encryption-rotation.ts',
		],
	},
	'test:image-store-listing': {
		excludes: COMMON_EXCLUDES,
		globs: [
			'scripts/lib/third-party-licenses/image-inventory.ts',
			'scripts/lib/third-party-licenses/image-notices.ts',
			'scripts/lib/third-party-licenses/image-store.ts',
			'scripts/test-image-store-listing.ts',
		],
	},
	'test:license-collect-workspace': {
		excludes: COMMON_EXCLUDES,
		globs: [
			'scripts/lib/third-party-licenses/collect.ts',
			'scripts/test-license-collect-workspace.ts',
		],
	},
	// In-process against a temp SQLite file through the full API app, so any backend change re-runs it.
	'test:lockout-refresh': {
		excludes: COMMON_EXCLUDES,
		globs: [
			'backend/drizzle/**',
			'backend/src/**',
			'scripts/lib/temp-db-app.ts',
			'scripts/lib/test-auth-keys.ts',
			'scripts/test-lockout-refresh.ts',
		],
	},
	// Loads configuration in process and scans every backend source file for an entry point.
	'test:logger-configured': {
		excludes: COMMON_EXCLUDES,
		globs: [
			'backend/src/**',
			'scripts/lib/logger-file-fixture.ts',
			'scripts/lib/smoke/env.ts',
			'scripts/test-logger-configured.ts',
			'scripts/test-logger-fallback.ts',
		],
	},
	// In-process against a temp SQLite file through the full API app, so any backend change re-runs it.
	'test:logout-audit-attribution': {
		excludes: COMMON_EXCLUDES,
		globs: [
			'backend/drizzle/**',
			'backend/src/**',
			'scripts/lib/test-auth-keys.ts',
			'scripts/test-logout-audit-attribution.ts',
		],
	},
	'test:nginx-security': {
		excludes: COMMON_EXCLUDES,
		globs: [
			'docker/nginx.conf',
			'scripts/lib/nginx-security.ts',
			'scripts/test-nginx-security.ts',
		],
	},
	// In-process temp-DB gate: it applies the migrations and drives the settings service, so its
	// world is the backend source plus the gate script itself.
	'test:oauth-secret-update': {
		excludes: COMMON_EXCLUDES,
		globs: ['backend/drizzle/**', 'backend/src/**', 'scripts/test-oauth-secret-update.ts'],
	},
	// In-process temp-DB gate: it applies the migrations, runs the seed and drives the onboarding
	// service through the settings cache, so its world is the backend source plus the gate script.
	'test:onboarding-reset': {
		excludes: COMMON_EXCLUDES,
		globs: ['backend/drizzle/**', 'backend/src/**', 'scripts/test-onboarding-reset.ts'],
	},
	'test:prettier-cache': {
		excludes: COMMON_EXCLUDES,
		globs: ['.prettierrc', 'package.json', 'scripts/test-prettier-cache.ts'],
	},
	// In-process against a temp SQLite file through the full API app, so any backend change re-runs it.
	'test:refresh-sessions': {
		excludes: COMMON_EXCLUDES,
		globs: [
			'backend/drizzle/**',
			'backend/src/**',
			'scripts/lib/test-auth-keys.ts',
			'scripts/test-refresh-sessions.ts',
		],
	},
	// Copies the notes script and its changelog helper into a throwaway repository and runs them,
	// so its world is those two files and the gate.
	'test:release-notes-changelog': {
		excludes: COMMON_EXCLUDES,
		globs: [
			'scripts/lib/release-changelog.ts',
			'scripts/release-notes.ts',
			'scripts/test-release-notes-changelog.ts',
		],
	},
	// Fixture lockfiles and a fixed audit report; the step's own `bun audit` call is replaced.
	'test:report-advisories': {
		excludes: COMMON_EXCLUDES,
		globs: [
			'scripts/lib/advisories.ts',
			'scripts/lib/skip-report.ts',
			'scripts/report-advisories.ts',
			'scripts/test-report-advisories.ts',
		],
	},
	// Imports parseInterval from schedulerRegistry.ts, which reaches the database and logger modules,
	// and reads schedulerTicks.ts, so the whole backend source tree is the input.
	'test:scheduler-long-interval': {
		excludes: COMMON_EXCLUDES,
		globs: ['backend/src/**', 'package.json', 'scripts/test-scheduler-long-interval.ts'],
	},
	// secretPermissions.ts imports configSecrets.ts (the ACL child's environment), which reaches the
	// config logger, so the whole backend source tree is the input.
	'test:secret-permissions': {
		excludes: COMMON_EXCLUDES,
		globs: [
			'backend/src/**',
			'scripts/lib/app-config-types.ts',
			'scripts/lib/crypto-keys.ts',
			'scripts/lib/owner-only.ts',
			'scripts/load-json-config.ts',
			'scripts/test-secret-permissions.ts',
		],
	},
	// Starts the real backend twice, and runs setup's config step on copies of the tracked files.
	'test:security-txt': {
		excludes: COMMON_EXCLUDES,
		globs: [
			'backend/drizzle/**',
			'backend/src/**',
			'config/example.json',
			'docker/nginx.conf',
			'scripts/lib/config-validation.ts',
			'scripts/lib/crypto-keys.ts',
			'scripts/lib/regression/**',
			'scripts/lib/setup/**',
			'scripts/lib/template/types.ts',
			'scripts/test-security-txt.ts',
			'shared/src/**',
		],
	},
	// Drives the real SMTP config routes through the API app on a migrated temp database, so its
	// world is the migrations, the backend sources, the two helpers and the gate.
	'test:smtp-config-masked': {
		excludes: COMMON_EXCLUDES,
		globs: [
			'backend/drizzle/**',
			'backend/src/**',
			'scripts/lib/isolated-config.ts',
			'scripts/lib/temp-db-app.ts',
			'scripts/lib/test-auth-keys.ts',
			'scripts/test-smtp-config-masked.ts',
		],
	},
	// Sends through the real transport to a local server that accepts and never greets.
	'test:smtp-silent-server': {
		excludes: COMMON_EXCLUDES,
		globs: [
			'backend/drizzle/**',
			'backend/src/**',
			'scripts/lib/temp-db-app.ts',
			'scripts/test-smtp-silent-server.ts',
		],
	},
	'test:static-delivery-probe': {
		excludes: COMMON_EXCLUDES,
		globs: [
			'scripts/lib/compression-probe.ts',
			'scripts/lib/static-delivery.ts',
			'scripts/test-static-delivery-probe.ts',
			'scripts/verify-compression.ts',
		],
	},
	// Starts real temp databases through the shared helper (migrations included) and checks what
	// dispose leaves, so its world is the migrations, the backend sources, the helper and the gate.
	'test:temp-db-teardown': {
		excludes: COMMON_EXCLUDES,
		globs: [
			'backend/drizzle/**',
			'backend/src/**',
			'scripts/lib/auth-ordering-fixture.ts',
			'scripts/lib/disposable-env.ts',
			'scripts/lib/exit-cleanup-cases.ts',
			'scripts/lib/fixture-teardown.ts',
			'scripts/lib/isolated-config.ts',
			'scripts/lib/temp-db-app.ts',
			'scripts/lib/test-auth-keys.ts',
			'scripts/test-temp-db-teardown.ts',
		],
	},
	'test:vendored-licenses': {
		excludes: COMMON_EXCLUDES,
		globs: [
			'frontend/src/components/ui/**/*.tsx',
			'licenses/BUN-LICENSE.md',
			'licenses/SMOKESTACK-MIT.txt',
			'licenses/shadcn-ui-MIT.txt',
			'licenses/vendored-materials.json',
			'scripts/lib/third-party-licenses/runtime-materials.ts',
			'scripts/lib/third-party-licenses/vendored.ts',
			'scripts/test-vendored-licenses.ts',
		],
	},
	// Imports the webhook sender, the SSRF validator, the startup check and the log redaction hook,
	// which reach the config loader and logger, so the whole backend source tree is the input.
	'test:webhook-tls-name': {
		excludes: COMMON_EXCLUDES,
		globs: ['backend/src/**', 'scripts/test-webhook-tls-name.ts'],
	},
};
