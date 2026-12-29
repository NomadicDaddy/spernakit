/**
 * Cache dependencies for the feature-integration guard and its real-CLI regression, and for the
 * checks that run real servers.
 *
 * The first two move together because the regression exercises the guard against an isolated
 * project root. Keeping them outside `steps-checks.ts` leaves that broader guard map below the
 * repository's 300-line ceiling.
 */

import { COMMON_EXCLUDES } from './globs.ts';
import { type StepDependencies } from './types.ts';

export const INTEGRATION_STEP_DEPENDENCIES: Record<string, StepDependencies> = {
	'check:feature-integration': {
		excludes: COMMON_EXCLUDES,
		globs: [
			'backend/src/app.ts',
			'backend/src/create-api-app*.ts',
			'backend/src/routes/**/*.ts',
			'frontend/src/**/*.ts',
			'frontend/src/**/*.tsx',
			'scripts/check-feature-integration.ts',
			'scripts/lib/feature-integration/**/*.ts',
		],
	},
	'test:feature-integration': {
		excludes: COMMON_EXCLUDES,
		globs: [
			'package.json',
			'scripts/check-feature-integration.ts',
			'scripts/lib/feature-integration/**/*.ts',
			'scripts/test-feature-integration.ts',
		],
	},
	'test:scaffolded-hooks': {
		excludes: COMMON_EXCLUDES,
		globs: [
			'package.json',
			'scripts/check-template-drift.ts',
			'scripts/lib/init/scaffold.ts',
			'scripts/lib/scaffolded-hooks/*.ts',
			'scripts/lib/skip-report.ts',
			'scripts/lib/template/*.ts',
			'scripts/smokestack/hooks/**/*',
			'scripts/test-scaffolded-hooks.ts',
		],
	},
	'test:wait-for-http': {
		excludes: COMMON_EXCLUDES,
		globs: [
			'package.json',
			'scripts/smoke.json',
			'scripts/test-wait-for-http.ts',
			'scripts/wait-for-http.ts',
		],
	},
	'test:wait-for-port': {
		excludes: COMMON_EXCLUDES,
		globs: [
			'backend/package.json',
			'backend/src/config/**',
			'backend/src/db/migrate/lock.ts',
			'package.json',
			'scripts/dev-with-logs.ts',
			'scripts/lib/app-config-types.ts',
			'scripts/lib/crypto-keys.ts',
			'scripts/lib/process/**',
			'scripts/load-json-config.ts',
			'scripts/smoke.json',
			'scripts/start.ts',
			'scripts/stop.ts',
			'scripts/test-wait-for-port.ts',
		],
	},
	// Imports the webhook sender, the SSRF validator, the startup check and the log redaction hook,
	// which reach the config loader and logger, so the whole backend source tree is the input.
	'test:webhook-tls-name': {
		excludes: COMMON_EXCLUDES,
		globs: [
			'backend/src/**',
			'scripts/lib/isolated-config.ts',
			'scripts/lib/webhook-address-checks.ts',
			'scripts/test-webhook-tls-name.ts',
		],
	},
};
