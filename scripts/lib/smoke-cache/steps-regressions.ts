/**
 * Cache dependencies for the regression gates: the ones that drive the running application in
 * process, against a temp database or a rendered page, to prove a fixed defect stays fixed.
 *
 * Split from `steps-toolchain.ts`, which holds the steps that compile, lint, format, validate
 * config, or exercise a script in isolation. These are a different kind of world: each one's
 * dependency set is the slice of the application its request passes through, so they move when
 * the product moves rather than when the toolchain does. `dependencies.ts` merges every map into
 * the single one the cache consumes.
 *
 * The gates whose question needs the API standing up live here. The ones whose world is the
 * page rather than the server live in `steps-regressions-browser.ts`, and the ones that ask
 * about workspaces live in `steps-regressions-workspace.ts`. Both were split out when the set
 * outgrew the 300-line modularity gate.
 */

import { COMMON_EXCLUDES } from './globs.ts';
import { type StepDependencies } from './types.ts';

export const REGRESSION_STEP_DEPENDENCIES: Record<string, StepDependencies> = {
	// Sends real sign-ins through the limiter and reads the settings route back, so its world is
	// the rate limit plugin family, the auth security service that owns the shared rule, the login
	// and settings routes the two probes use and the mount table that reaches them, the fixture
	// that boots the API, and the card that states the result to a reader.
	'test:auth-rate-limit-state': {
		excludes: COMMON_EXCLUDES,
		globs: [
			'backend/src/config/**',
			'backend/src/create-api-app.ts',
			'backend/src/db/seed/**',
			'backend/src/plugins/**',
			'backend/src/routes/auth/**',
			'backend/src/routes/domain.ts',
			'backend/src/routes/settings/auth-security.ts',
			'backend/src/services/auth/authSecurityService.ts',
			'backend/src/services/authService.ts',
			'frontend/src/api/authSecurity.ts',
			'frontend/src/pages/settings/auth/AuthRateLimitSection.tsx',
			'frontend/src/pages/settings/auth/AuthenticationTab.tsx',
			'scripts/lib/auth-ordering-fixture.ts',
			'scripts/lib/disposable-env.ts',
			'scripts/lib/fixture-teardown.ts',
			'scripts/lib/temp-db-app.ts',
			'scripts/lib/test-auth-keys.ts',
			'scripts/test-auth-rate-limit-state.ts',
		],
	},
	// Sets and reads the supersede link through the real routes against a temp database, so its
	// world is the bug routes and both services behind them, the migrations that add the column
	// the link lives in, the plugins those requests pass through, and the seed that supplies the
	// reporter and the administrator the two halves of the authorization rule are checked with.
	'test:bug-report-supersede': {
		excludes: COMMON_EXCLUDES,
		globs: [
			'backend/drizzle/**',
			'backend/src/db/schema/bugReports.ts',
			'backend/src/db/seed/**',
			'backend/src/plugins/**',
			'backend/src/routes/bugs.helpers.ts',
			'backend/src/routes/bugs.ts',
			'backend/src/services/bug/bugSupersedeService.ts',
			'backend/src/services/bugReportService.ts',
			'scripts/lib/bug-supersede-world.ts',
			'scripts/lib/temp-db-app.ts',
			'scripts/lib/test-auth-keys.ts',
			'scripts/test-bug-report-supersede.ts',
		],
	},
	// Submits through the real route against a temp database, so its world is the intake route and
	// the service behind it, the plugins those requests pass through, the seed that supplies the
	// account, and the table the report lands in.
	'test:bug-report-whitespace': {
		excludes: COMMON_EXCLUDES,
		globs: [
			'backend/src/db/schema/bugReports.ts',
			'backend/src/db/seed/**',
			'backend/src/plugins/**',
			'backend/src/routes/bugs.helpers.ts',
			'backend/src/routes/bugs.ts',
			'backend/src/services/bugReportService.ts',
			'scripts/lib/temp-db-app.ts',
			'scripts/lib/test-auth-keys.ts',
			'scripts/test-bug-report-whitespace.ts',
		],
	},
	'test:cookie-headers': {
		excludes: COMMON_EXCLUDES,
		globs: [
			'backend/src/config/**',
			'backend/src/constants/auth.ts',
			'backend/src/utils/auth/authHelpers.ts',
			'scripts/test-cookie-headers.ts',
		],
	},
	// Drives the real API in process against a temp database, so its world is the dashboard
	// routes and services it calls, the plugins and guards those routes stack, and the schema.
	'test:dashboard-share-revoke': {
		excludes: COMMON_EXCLUDES,
		globs: [
			'backend/src/db/schema/**',
			'backend/src/guards/**',
			'backend/src/plugins/**',
			'backend/src/routes/dashboards/**',
			'backend/src/services/dashboard/**',
			'scripts/lib/temp-db-app.ts',
			'scripts/lib/test-auth-keys.ts',
			'scripts/test-dashboard-share-revoke.ts',
		],
	},
	// Spawns a probe through the real spawn-background wiring and reads the log files back, so
	// its world is the logger and the configuration it reads, the spawn helpers, and the probe.
	// The logger and config modules reach the redaction, path and transport modules beside them,
	// and those reach further, so the whole backend source tree is the input.
	'test:error-log-wiring': {
		excludes: COMMON_EXCLUDES,
		globs: [
			'backend/src/**',
			'config/**',
			'scripts/lib/process/**',
			'scripts/test-error-log-wiring.ts',
		],
	},
	// Drives the memory runner against the live process with the thresholds moved around it, reading
	// them out of a temp SQLite file, so its world is the health services, the defaults they fall
	// back to, the settings store the thresholds live in, and the gate itself.
	'test:memory-health-thresholds': {
		excludes: COMMON_EXCLUDES,
		globs: [
			'backend/drizzle/**',
			'backend/src/constants/health.ts',
			'backend/src/db/**',
			'backend/src/services/health/**',
			'backend/src/services/settings/**',
			'backend/src/services/settingsService.ts',
			'scripts/test-memory-health-thresholds.ts',
		],
	},
	// Seeds a day of one-minute samples into a temp SQLite file and reads the history back through
	// the query service, so its world is that service, the route whose cap and window it answers
	// under, the schema and migrations the seed writes through, and the gate itself.
	'test:metrics-history-window': {
		excludes: COMMON_EXCLUDES,
		globs: [
			'backend/drizzle/**',
			'backend/src/constants/pagination.ts',
			'backend/src/db/**',
			'backend/src/routes/system/metrics.ts',
			'backend/src/services/metrics/**',
			'scripts/test-metrics-history-window.ts',
		],
	},
	// Extracts the live spec in process through the api-types extractor, so its world is the
	// extractor and the whole backend source the spec is built from.
	'test:openapi-health-examples': {
		excludes: COMMON_EXCLUDES,
		globs: [
			'backend/src/**',
			'bun.lock',
			'package.json',
			'scripts/lib/api-types/spec-extract.ts',
			'scripts/test-openapi-health-examples.ts',
		],
	},
	// Reads the shared page-size module in process and scans the two Selects that render from it, so
	// its world is that module, both controls, the store that holds the size, and the server-side
	// default the module is kept equal to.
	'test:page-size-options': {
		excludes: COMMON_EXCLUDES,
		globs: [
			'backend/src/services/user/userSettingsService.ts',
			'frontend/src/components/shared/data-table/DataTablePagination.tsx',
			'frontend/src/lib/pageSize.ts',
			'frontend/src/pages/profile/DisplayPreferences.tsx',
			'frontend/src/stores/layoutStore.ts',
			'scripts/test-page-size-options.ts',
		],
	},
	'test:password-policy': {
		excludes: COMMON_EXCLUDES,
		globs: [
			'backend/src/routes/auth/password-reset.ts',
			'backend/src/routes/auth/register.ts',
			'backend/src/routes/users/profile.ts',
			'backend/src/utils/auth/passwordValidation.ts',
			'scripts/test-password-policy.ts',
		],
	},
	// Boots the real application and sends one anonymous request per registered route, so its
	// world is every route file, the plugins and guards those requests pass through, the app
	// bootstrap that mounts them, the migrations and seed the boot needs, and the list of routes
	// that are public on purpose.
	'test:public-route-surface': {
		excludes: COMMON_EXCLUDES,
		globs: [
			'backend/drizzle/**',
			'backend/src/create-api-app.ts',
			'backend/src/db/seed/**',
			'backend/src/guards/**',
			'backend/src/plugins/**',
			'backend/src/routes/**',
			'backend/src/swaggerDocs.ts',
			'scripts/lib/public-routes.ts',
			'scripts/lib/temp-db-app.ts',
			'scripts/test-public-route-surface.ts',
		],
	},
	// Same in-process temp-DB shape as `test:impersonation-audit` above.
	'test:retention-zero': {
		excludes: COMMON_EXCLUDES,
		globs: [
			'backend/drizzle/**',
			'backend/src/**',
			'scripts/lib/temp-db-app.ts',
			'scripts/test-retention-zero.ts',
		],
	},
	// Walks the bundler's import graph from app.ts, so its world is all backend source, the
	// lockfile that resolves the packages it reaches, and the spec extractor it reads.
	'test:swagger-dev-only': {
		excludes: COMMON_EXCLUDES,
		globs: [
			'backend/src/**',
			'bun.lock',
			'package.json',
			'scripts/lib/api-types/spec-extract.ts',
			'scripts/test-swagger-dev-only.ts',
		],
	},
	// Runs in process against the loaded configuration: what it asserts moves when the file
	// validation service, the request-body ceiling, or the configured MIME allowlist and size
	// limits move, so the config tree is part of its world alongside the backend source.
	'test:upload-validation': {
		excludes: COMMON_EXCLUDES,
		globs: ['backend/src/**', 'config/**', 'scripts/test-upload-validation.ts'],
	},
	// Builds validation failures in process against the shared message formatter, so its world is
	// that formatter and the gate itself. The route schemas it describes are covered by the gates
	// that exercise those routes.
	'test:validation-union-values': {
		excludes: COMMON_EXCLUDES,
		globs: [
			'backend/src/utils/validationErrorMessage.ts',
			'scripts/test-validation-union-values.ts',
		],
	},
};
