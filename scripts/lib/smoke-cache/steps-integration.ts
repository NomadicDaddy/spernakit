/**
 * Cache dependencies for the feature-integration guard and its real-CLI regression.
 *
 * These entries move together because the regression exercises the guard against an isolated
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
			'backend/src/config/configSecrets.ts',
			'backend/src/config/databaseLocation.ts',
			'backend/src/db/migrate/lock.ts',
			'scripts/lib/process/kill.ts',
			'scripts/lib/process/migration-wait-checks.ts',
			'scripts/lib/process/migration-wait.ts',
			'scripts/lib/process/pid-files.ts',
			'scripts/lib/process/ports.ts',
			'scripts/lib/process/process-parent.ts',
			'scripts/lib/process/process-start.ts',
			'scripts/lib/process/spawn-background.ts',
			'scripts/lib/process/stop-identity-checks.ts',
			'scripts/lib/process/stop-launched.ts',
			'scripts/lib/process/stop-service.ts',
			'scripts/smoke.json',
			'scripts/test-wait-for-port.ts',
		],
	},
};
