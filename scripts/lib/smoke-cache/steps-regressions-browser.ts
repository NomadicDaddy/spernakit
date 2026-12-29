/**
 * Cache dependencies for the regression gates whose world is the page.
 *
 * Split out of `steps-regressions.ts` when the two together outgrew the 300-line modularity
 * gate. The seam is what the gate has to reach for to ask its question: these render the
 * frontend or read its source, so they move when the browser code moves, while the ones left
 * behind bring the API up against a temp database and move when the server does.
 * `dependencies.ts` merges every map into the single one the cache consumes.
 */

import { COMMON_EXCLUDES } from './globs.ts';
import { type StepDependencies } from './types.ts';

export const BROWSER_REGRESSION_STEP_DEPENDENCIES: Record<string, StepDependencies> = {
	// Renders the real dashboard widget renderer in process, so its world is most of frontend/src:
	// the widget, the renderer, the auth store and authorization hook, the health API client and the
	// query client, plus the app slug the source tree reads at import time.
	'test:alert-list-widget': {
		excludes: COMMON_EXCLUDES,
		globs: [
			'backend/src/config/defaults.json',
			'frontend/src/**',
			'scripts/lib/frontend-render.ts',
			'scripts/test-alert-list-widget.ts',
		],
	},
	// Renders the real sign-in, registration and recovery pages.
	'test:auth-entry-guidance': {
		excludes: COMMON_EXCLUDES,
		globs: [
			'backend/src/config/defaults.json',
			'frontend/src/**',
			'scripts/lib/frontend-render.ts',
			'scripts/test-auth-entry-guidance.ts',
			'shared/src/**',
		],
	},
	// Reads the retry and throw rules in process and then reads the two files it cannot reach from
	// an assertion: the query client that wires them in, and the toast module that decides what a
	// rejected read says.
	'test:bad-request-recovery': {
		excludes: COMMON_EXCLUDES,
		globs: [
			// It loads the app's modules by name and renders its pages.
			'backend/src/config/defaults.json',
			'frontend/src/**/*.ts',
			'frontend/src/**/*.tsx',
			'scripts/test-bad-request-recovery.ts',
		],
	},
	// Imports the frontend page tree in process and renders it, so its world is most of
	// frontend/src rather than a named handful of files: the query client, the API client the
	// page fetches through, the page and its child components, and the app slug the source tree
	// reads at import time.
	'test:dashboard-not-found': {
		excludes: COMMON_EXCLUDES,
		globs: [
			'backend/src/config/defaults.json',
			'frontend/src/**',
			'scripts/lib/dashboard-write-cases.ts',
			'scripts/lib/failed-request-cases.ts',
			'scripts/lib/frontend-render.ts',
			'scripts/test-dashboard-not-found.ts',
			'shared/src/**',
		],
	},
	// Renders the real data panel with the table list of a real, throwaway database.
	'test:data-viewer-read-only-tables': {
		excludes: COMMON_EXCLUDES,
		globs: [
			'backend/drizzle/**',
			'backend/src/**',
			'frontend/src/**',
			'scripts/lib/frontend-render.ts',
			'scripts/lib/temp-db-app.ts',
			'scripts/test-data-viewer-read-only-tables.ts',
			'shared/src/**',
		],
	},
	'test:date-format-preferences': {
		excludes: COMMON_EXCLUDES,
		globs: [
			'frontend/src/hooks/useFormatters.ts',
			'frontend/src/lib/dateTimePreferences.ts',
			'frontend/src/pages/dashboards/SharedDashboardPage.tsx',
			'frontend/src/pages/profile/DisplayPreferences.tsx',
			'scripts/test-date-format-preferences.ts',
		],
	},
	// Runs the focus-origin rule against the stand-in document and then reads the two overlay
	// components that call it, so its world is the rule, the stand-in, and the pair of components
	// that must keep reading the origin on open and re-checking it on close.
	'test:dialog-focus-return': {
		excludes: COMMON_EXCLUDES,
		globs: [
			'frontend/src/components/ui/alert-dialog.tsx',
			'frontend/src/components/ui/dialog.tsx',
			'frontend/src/lib/focusReturn.ts',
			'scripts/lib/focus-dom.ts',
			'scripts/test-dialog-focus-return.ts',
		],
	},
	// Reads the frontend source tree for a dialog that clears its own form on the way out of a
	// submit, and drives the scan over synthetic fixtures, so its world is the whole frontend
	// source plus the scan and the gate that runs it.
	'test:dialog-form-survival': {
		excludes: COMMON_EXCLUDES,
		globs: [
			'frontend/src/**',
			'scripts/lib/dialog-form-survival.ts',
			'scripts/test-dialog-form-survival.ts',
		],
	},
	// The pure query-string rule; the page itself is regression-suite TC-006.
	'test:erd-table-select': {
		excludes: COMMON_EXCLUDES,
		globs: [
			'frontend/src/pages/settings/database/databaseTabParams.ts',
			'scripts/test-erd-table-select.ts',
		],
	},
	// The pure draft and patch rule; the form itself is regression-suite TC-007.
	'test:health-config-draft': {
		excludes: COMMON_EXCLUDES,
		globs: [
			'frontend/src/pages/settings/health/healthConfigDraft.ts',
			'scripts/lib/health-config-draft-edit-cases.ts',
			'scripts/test-health-config-draft.ts',
		],
	},
	// Drives the route-neutral token reader in process, then reads the MFA page to prove the
	// fragment migration, verification calls and expired-token redirect remain wired to it.
	'test:mfa-token-transport': {
		excludes: COMMON_EXCLUDES,
		globs: [
			'frontend/src/lib/mfaTokenTransport.ts',
			'frontend/src/pages/auth/MfaVerifyPage.tsx',
			'scripts/test-mfa-token-transport.ts',
		],
	},
	// Reads the frontend source tree for a component that adjusts state during render, and drives
	// the scan itself over synthetic fixtures, so its world is the whole frontend source plus the
	// scan and the gate that runs it.
	'test:render-phase-sync': {
		excludes: COMMON_EXCLUDES,
		globs: [
			'frontend/src/**',
			'scripts/lib/render-phase-sync.ts',
			'scripts/test-render-phase-sync.ts',
		],
	},
	// Dispatches its own navigations at the module that holds a skipped transition's promises, and
	// then reads the three files it cannot reach from an assertion: the stylesheet, which has to
	// keep the cross-document opt-in out, the entry point that subscribes, and the crawl harness
	// that has to stay able to fail on this noise.
	'test:view-transition-abort': {
		excludes: COMMON_EXCLUDES,
		globs: [
			'frontend/src/lib/viewTransitions.ts',
			'frontend/src/main.tsx',
			'frontend/src/tailwind.css',
			'scripts/crawltest-events.ts',
			'scripts/crawltest-types.ts',
			'scripts/test-view-transition-abort.ts',
		],
	},
};
