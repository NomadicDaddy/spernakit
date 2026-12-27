/**
 * Cache dependencies for the authentication and session regression gates: the ones that sign
 * in through the real login path, drive token or password behavior, and read the result back
 * through the API. They share the ephemeral key fixture (`scripts/lib/test-auth-keys.ts`), so
 * they move together and their worlds are mostly the auth tree.
 *
 * Split from `steps-regressions.ts` when the input maps for the extracted test helpers grew the
 * set past the 300-line modularity gate, following the same split as
 * `steps-regressions-browser.ts` and `steps-regressions-workspace.ts`.
 */

import { COMMON_EXCLUDES } from './globs.ts';
import { type StepDependencies } from './types.ts';

/** What a gate reads that boots the real API with `startFixture`, besides the gate itself. */
const FIXTURE_APP_GLOBS = [
	'backend/drizzle/**',
	'backend/src/**',
	'scripts/lib/auth-ordering-fixture.ts',
	'scripts/lib/disposable-env.ts',
	'scripts/lib/fixture-teardown.ts',
	'scripts/lib/temp-db-app.ts',
	'scripts/lib/test-auth-keys.ts',
];

export const AUTH_REGRESSION_STEP_DEPENDENCIES: Record<string, StepDependencies> = {
	// Runs the real API with only the mail transport replaced, and follows the mailed links.
	'test:admin-email-verification': {
		excludes: COMMON_EXCLUDES,
		globs: [...FIXTURE_APP_GLOBS, 'scripts/test-admin-email-verification.ts'],
	},
	'test:api-key-limits': {
		excludes: COMMON_EXCLUDES,
		globs: [...FIXTURE_APP_GLOBS, 'scripts/test-api-key-limits.ts'],
	},
	// Mandatory API-key request signing (the residual core of the 2026-10-20 SECURITY audit High):
	// the gate mints a real key and boots the whole application, then sends signed requests through
	// the mounted audit, task and bug routes to their handlers and the database, so all of
	// backend/src decides the verdict - kept identical to the runner's smokestack.json inputs.
	// Its native Elysia preflight also guards the patched params/defaulting boundary in both builds.
	'test:api-key-request-signing': {
		excludes: COMMON_EXCLUDES,
		globs: [
			'backend/drizzle/*.sql',
			'backend/src/**',
			'patches/elysia@1.4.32.patch',
			'scripts/lib/crypto-keys.ts',
			'scripts/lib/test-auth-keys.ts',
			'scripts/test-api-key-request-signing.ts',
			'scripts/test-elysia-native-params.ts',
		],
	},
	// Signs in through the real login route and reads the log back through the real listing, so
	// its world is the audit writer and reader, the field allowlist they share, and everything the
	// two requests pass through on the way.
	'test:audit-outcome-filter': {
		excludes: COMMON_EXCLUDES,
		globs: [
			'backend/src/db/schema/**',
			'backend/src/db/seed/**',
			'backend/src/plugins/**',
			'backend/src/routes/audit.ts',
			'backend/src/routes/auth/**',
			'backend/src/services/auditService.ts',
			'backend/src/services/audit/*.ts',
			'backend/src/services/authService.ts',
			'backend/src/utils/fieldSelection.ts',
			'scripts/lib/audit-filter-seed.ts',
			'scripts/lib/temp-db-app.ts',
			'scripts/lib/test-auth-keys.ts',
			'scripts/test-audit-outcome-filter.ts',
		],
	},
	// Signs in over a real socket from many forwarded addresses; its world is the backend and fixture.
	'test:auth-account-rate-limit': {
		excludes: COMMON_EXCLUDES,
		globs: [...FIXTURE_APP_GLOBS, 'scripts/test-auth-account-rate-limit.ts'],
	},
	// Asserts the lifecycle stage authorization runs at, so its world is the plugins that carry the
	// guards and the limiter, the error handler that turns their throw back into a response, the one
	// representative route it exercises, and every route file it scans for a guard that has gone
	// back to beforeHandle, plus the fixture (and the config and helpers it imports) that boots it.
	'test:auth-before-validation': {
		excludes: COMMON_EXCLUDES,
		globs: [
			'backend/src/config/**',
			'backend/src/create-api-app.ts',
			'backend/src/db/seed/**',
			'backend/src/guards/**',
			'backend/src/plugins/**',
			'backend/src/routes/**',
			'backend/src/utils/errorResponse.ts',
			'backend/src/utils/preValidationRejection.ts',
			'scripts/lib/auth-ordering-fixture.ts',
			'scripts/lib/auth-ordering.ts',
			'scripts/lib/disposable-env.ts',
			'scripts/lib/fixture-teardown.ts',
			'scripts/lib/temp-db-app.ts',
			'scripts/lib/test-auth-keys.ts',
			'scripts/test-auth-before-validation.ts',
		],
	},
	// Sends real logins and refreshes through the limiter against a migrated temp database, so its
	// world is the migrations, the backend sources, the fixture that boots the API, and the gate.
	'test:auth-session-rate-limit': {
		excludes: COMMON_EXCLUDES,
		globs: [...FIXTURE_APP_GLOBS, 'scripts/test-auth-session-rate-limit.ts'],
	},
	// Boots the API on a temp database, and runs the migrations and the seed on others.
	'test:email-normalization': {
		excludes: COMMON_EXCLUDES,
		globs: [...FIXTURE_APP_GLOBS, 'scripts/test-email-normalization.ts'],
	},
	// Runs in-process against a temp SQLite file (like `test:retention-zero`), so its world is the
	// backend source plus the migrations it applies; a change anywhere in backend/src re-runs it.
	'test:impersonation-audit': {
		excludes: COMMON_EXCLUDES,
		globs: [
			'backend/drizzle/**',
			'backend/src/**',
			'scripts/lib/test-auth-keys.ts',
			'scripts/test-impersonation-audit.ts',
		],
	},
	// Seeds through the real seed path and reads the checklist over the real API, so its world is
	// the onboarding service and route, the accounts and settings the seed writes, the password
	// writers it drives, and the guard those requests pass through. It also resolves the step's link
	// against the frontend, which adds the account pages and the route table it reads them from.
	'test:onboarding-password-step': {
		excludes: COMMON_EXCLUDES,
		globs: [
			'backend/src/db/schema/**',
			'backend/src/db/seed/**',
			'backend/src/plugins/**',
			'backend/src/routes/onboarding.ts',
			'backend/src/services/auth/**',
			'backend/src/services/onboardingService.ts',
			'backend/src/services/user/userPasswordAdminService.ts',
			'backend/src/utils/auth/**',
			'frontend/src/pages/profile/**',
			'frontend/src/routes/lazyPages.ts',
			'frontend/src/routes/routeGroups.tsx',
			'scripts/lib/password-form-route.ts',
			'scripts/lib/temp-db-app.ts',
			'scripts/lib/test-auth-keys.ts',
			'scripts/test-onboarding-password-step.ts',
		],
	},
	// Drives the password change service on a migrated temp database.
	'test:password-change-claim': {
		excludes: COMMON_EXCLUDES,
		globs: [
			'backend/drizzle/**',
			'backend/src/**',
			'scripts/lib/temp-db-app.ts',
			'scripts/test-password-change-claim.ts',
		],
	},
	// Boots the API on a migrated temp database and asks routes as an account that must change its password.
	'test:password-change-guard': {
		excludes: COMMON_EXCLUDES,
		globs: [...FIXTURE_APP_GLOBS, 'scripts/test-password-change-guard.ts'],
	},
	// Drives the three routes that re-check a current password in process and then reads those
	// route files back for a rejection that answers with the sign-in code, so its world is the
	// route tree, the services behind it, the shared error codes both sides name, the module the
	// browser keeps its sentences in, and the fixture, scan and gate themselves.
	'test:step-up-password-message': {
		excludes: COMMON_EXCLUDES,
		globs: [
			'backend/src/config/**',
			'backend/src/routes/**',
			'backend/src/services/auth/**',
			'backend/src/utils/errorResponse.ts',
			'backend/src/utils/errorResponseBuilders.ts',
			'frontend/src/api/errorHandling.ts',
			'scripts/lib/auth-ordering-fixture.ts',
			'scripts/lib/disposable-env.ts',
			'scripts/lib/fixture-teardown.ts',
			'scripts/lib/temp-db-app.ts',
			'scripts/lib/step-up-password.ts',
			'scripts/lib/test-auth-keys.ts',
			'scripts/test-step-up-password-message.ts',
			'shared/src/errorCodes.ts',
		],
	},
	// Boots the API the same way and sends wrong passwords to the three routes that ask for it again.
	'test:step-up-rate-limit': {
		excludes: COMMON_EXCLUDES,
		globs: [...FIXTURE_APP_GLOBS, 'scripts/test-step-up-rate-limit.ts'],
	},
	// Drives the real MFA setup, login-challenge and lifecycle services against a migrated temp
	// database, computing codes itself, so its world is the migrations, the backend sources and
	// the gate itself.
	'test:totp-replay': {
		excludes: COMMON_EXCLUDES,
		globs: [
			'backend/drizzle/**',
			'backend/src/**',
			'scripts/lib/totp-replay-races.ts',
			'scripts/test-totp-replay.ts',
		],
	},
	// Drives the real API key, user update, check-username and email-change routes against a
	// migrated temp database, so its world is the migrations, the backend sources, the fixture
	// that boots the API, and the gate itself.
	'test:unique-constraint-conflicts': {
		excludes: COMMON_EXCLUDES,
		globs: [...FIXTURE_APP_GLOBS, 'scripts/test-unique-constraint-conflicts.ts'],
	},
	// Drives the real single and bulk user-delete and bulk role routes against a migrated temp
	// database, so its world is the migrations, the backend sources, the fixture that boots the
	// API, and the gate itself.
	'test:user-delete-owner-guard': {
		excludes: COMMON_EXCLUDES,
		globs: [...FIXTURE_APP_GLOBS, 'scripts/test-user-delete-owner-guard.ts'],
	},
	// Puts a corpus of names to the shared validator and to the real create-user route in process,
	// and then reads both source trees for a rival copy of the rule, so its world is the frontend
	// and backend sources, the policy module they read, the fixture that boots the API, and the
	// scan and gate themselves.
	'test:username-parity': {
		excludes: COMMON_EXCLUDES,
		globs: [
			'backend/src/**',
			'frontend/src/**',
			'scripts/lib/auth-ordering-fixture.ts',
			'scripts/lib/disposable-env.ts',
			'scripts/lib/fixture-teardown.ts',
			'scripts/lib/temp-db-app.ts',
			'scripts/lib/username-parity.ts',
			'scripts/lib/test-auth-keys.ts',
			'scripts/test-username-parity.ts',
			'shared/src/usernamePolicy.ts',
		],
	},
	// Drives the real broadcast, subscribe and revalidation code on tracked connections whose token
	// expired or was revoked, against a migrated temp database through the installed SQLite
	// adapter, so bun.lock is part of its world along with the sources and the gate itself.
	'test:websocket-delivery-token': {
		excludes: COMMON_EXCLUDES,
		globs: [
			'backend/drizzle/**',
			'backend/src/**',
			'bun.lock',
			'scripts/test-websocket-delivery-token.ts',
			'shared/src/**',
		],
	},
	// Drives the real subscribe, broadcast, member-removal and revalidation code on tracked
	// connections against a migrated temp database through the installed SQLite adapter, so its
	// world is the migrations, the backend sources, bun.lock, the shared close code and the gate.
	'test:websocket-entitlements': {
		excludes: COMMON_EXCLUDES,
		globs: [
			'backend/drizzle/**',
			'backend/src/**',
			'bun.lock',
			'scripts/test-websocket-entitlements.ts',
			'shared/src/**',
		],
	},
	// Drives the real upgrade handler, logout route and revalidation against a migrated temp
	// database with ephemeral keys through the installed SQLite adapter, so its world is the
	// migrations, the backend sources, bun.lock, the key fixture and the gate itself.
	'test:websocket-token-revocation': {
		excludes: COMMON_EXCLUDES,
		globs: [
			'backend/drizzle/**',
			'backend/src/**',
			'bun.lock',
			'scripts/lib/crypto-keys.ts',
			'scripts/lib/test-auth-keys.ts',
			'scripts/test-websocket-token-revocation.ts',
		],
	},
	// Drives the real WebSocket revalidation with a fake clock and reads the handlers' timer call,
	// so its world is the backend sources, their config defaults and the gate itself.
	'test:ws-revalidation-ceiling': {
		excludes: COMMON_EXCLUDES,
		globs: [
			'backend/src/**',
			'backend/src/config/defaults.json',
			'scripts/test-ws-revalidation-ceiling.ts',
		],
	},
};
