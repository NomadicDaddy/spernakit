#!/usr/bin/env bun
/**
 * Regression coverage for the custom dashboard Alert List widget
 * (audit-techdebt-1795851917-custom-dashboard-alert-list-always-reports-no-active-alerts).
 *
 * The defect: the widget rendered the literal "No active alerts" whatever the system's state, so an
 * administrator saw an all-clear while unresolved alerts existed. The fix reads the ADMIN-only
 * `['health-history']` query, and one permission predicate (private data allowed in this view, and
 * the viewer ADMIN or higher) gates both the request and what is drawn.
 *
 * Every case renders the real DashboardWidgetRenderer, so the gate also proves the renderer forwards
 * `allowPrivateData` to the widget. The permission cases share one populated cache, the state a
 * public shared link would meet after an administrator opened /dashboard in the same tab.
 *
 * Runs in process. Nothing here touches the network, the database, or a browser.
 */
import {
	loadFromFrontend,
	type ReactModule,
	seedBrowserGlobals,
	type ServerRenderModule,
	visibleText,
} from './lib/frontend-render.ts';

const KEY = ['health-history'];
const ACTIVE = 'Disk space is below 10% free';
const RESOLVED = 'Memory heap recovered earlier';
const TITLE = 'System alerts';

const failures: string[] = [];
let checks = 0;
/**
 * Record a failure when a condition does not hold.
 *
 * @param condition - The expectation being checked.
 * @param message - What was expected, phrased so the failure output reads on its own.
 */
function assert(condition: boolean, message: string): void {
	checks += 1;
	if (!condition) failures.push(message);
}

interface QueryOptions {
	enabled?: unknown;
	queryKey?: unknown[];
}
interface TestClient {
	defaultQueryOptions: (options: QueryOptions) => unknown;
	prefetchQuery: (options: {
		queryFn: () => Promise<unknown>;
		queryKey: unknown[];
		retry: boolean;
	}) => Promise<void>;
	setQueryData: (key: unknown[], data: unknown) => void;
}
interface Modules {
	ApiError: new (message: string, status: number) => Error;
	authStore: {
		getInitialState: () => Record<string, unknown>;
		getState: () => Record<string, unknown>;
		setState: (state: Record<string, unknown>) => void;
	};
	makeClient: () => TestClient;
	QueryClientProvider: unknown;
	react: ReactModule;
	Renderer: unknown;
	server: ServerRenderModule;
}

function alert(id: number, message: string, resolvedAt: null | string, severity: string) {
	const createdAt = '2026-11-28T12:00:00.000Z';
	return {
		acknowledgedAt: null,
		acknowledgedBy: null,
		checkType: 'disk_space',
		createdAt,
		id,
		message,
		resolvedAt,
		severity,
	};
}
function history(alerts: unknown[]) {
	return { data: { alerts, history: [] } };
}

/**
 * Sign in as a role. A static render reads a zustand store's initial snapshot rather than its live
 * state, so the signed-in state is copied there too; in a browser the live state is what is read.
 *
 * @param m - The loaded modules.
 * @param role - The viewer's role.
 */
function signInAs(m: Modules, role: string): void {
	m.authStore.setState({
		isAuthenticated: true,
		user: { email: 'viewer@example.test', id: 7, role, username: 'viewer' },
	});
	Object.assign(m.authStore.getInitialState(), m.authStore.getState());
}

/**
 * Render one Alert List through the real renderer and report its text and the query's `enabled`.
 *
 * @param m - The loaded modules.
 * @param client - The query client holding this case's cache.
 * @param allowPrivateData - Whether the view may show private data, as the pages pass it.
 * @returns The rendered text, and every `enabled` value the widget asked the client for.
 */
function render(m: Modules, client: TestClient, allowPrivateData: boolean | undefined) {
	const enabled: unknown[] = [];
	const original = client.defaultQueryOptions.bind(client);
	client.defaultQueryOptions = (options) => {
		if (JSON.stringify(options.queryKey) === JSON.stringify(KEY)) enabled.push(options.enabled);
		return original(options);
	};
	const widget = {
		col: 0,
		dashboardId: 1,
		height: 3,
		id: 11,
		metricType: 'cpu_usage',
		options: null,
		refreshInterval: 30,
		row: 0,
		timeRange: '1h',
		title: TITLE,
		widgetType: 'alert_list',
		width: 4,
	};
	const props = allowPrivateData === undefined ? { widget } : { allowPrivateData, widget };
	const markup = m.server.renderToStaticMarkup(
		m.react.createElement(
			m.QueryClientProvider,
			{ client },
			m.react.createElement(m.Renderer, props),
		),
	);
	// React escapes an apostrophe as an entity; a reader sees the character.
	return { enabled, text: visibleText(markup).replaceAll('&#x27;', "'") };
}

function populated(m: Modules): TestClient {
	const client = m.makeClient();
	client.setQueryData(
		KEY,
		history([
			alert(1, ACTIVE, null, 'critical'),
			alert(2, RESOLVED, '2026-11-28T12:05:00.000Z', 'warn'),
		]),
	);
	return client;
}

function permissionCases(m: Modules): void {
	signInAs(m, 'ADMIN');
	const admin = render(m, populated(m), undefined);
	assert(
		admin.text.includes(ACTIVE),
		`an ADMIN private view did not list the active alert; it rendered: ${admin.text}`,
	);
	assert(
		admin.text.includes('Critical') && admin.text.includes('disk_space'),
		`the row lost its severity or check type; it rendered: ${admin.text}`,
	);
	assert(!admin.text.includes(RESOLVED), 'a resolved alert was listed as active');
	assert(
		!admin.text.includes('No active alerts'),
		'an all-clear was shown while an alert was active',
	);
	assert(
		admin.enabled.length > 0 && admin.enabled.every((e) => e === true),
		`the ADMIN private query was not enabled: ${JSON.stringify(admin.enabled)}`,
	);

	const shared = render(m, populated(m), false);
	assert(
		shared.text.includes('Alerts are not shown in this view'),
		`a public view did not say alerts are unavailable; it rendered: ${shared.text}`,
	);
	assert(
		!shared.text.includes(ACTIVE) && !shared.text.includes('disk_space'),
		'a public view showed alert content from a warm cache',
	);
	assert(
		shared.enabled.length > 0 && shared.enabled.every((e) => e === false),
		`a public view enabled the query: ${JSON.stringify(shared.enabled)}`,
	);

	signInAs(m, 'MANAGER');
	const manager = render(m, populated(m), undefined);
	assert(
		manager.text.includes('Alerts are not shown in this view'),
		`a MANAGER did not see unavailable; it rendered: ${manager.text}`,
	);
	assert(
		!manager.text.includes(ACTIVE) && !manager.text.includes('disk_space'),
		'a MANAGER saw alert content from a warm cache',
	);
	assert(
		manager.enabled.length > 0 && manager.enabled.every((e) => e === false),
		`a MANAGER view enabled the query: ${JSON.stringify(manager.enabled)}`,
	);
}

async function responseCases(m: Modules): Promise<void> {
	signInAs(m, 'ADMIN');
	const clear = m.makeClient();
	clear.setQueryData(KEY, history([alert(2, RESOLVED, '2026-11-28T12:05:00.000Z', 'warn')]));
	const empty = render(m, clear, undefined);
	assert(
		empty.text.includes('No active alerts') && !empty.text.includes(RESOLVED),
		`a successful response with no unresolved alert did not read as all clear; it rendered: ${empty.text}`,
	);

	const failed = m.makeClient();
	await failed.prefetchQuery({
		queryFn: () => Promise.reject(new m.ApiError('Internal Server Error', 500)),
		queryKey: KEY,
		retry: false,
	});
	const error = render(m, failed, undefined);
	assert(
		error.text.includes("Couldn't load alerts") && !error.text.includes('No active alerts'),
		`a failed request did not show the error state; it rendered: ${error.text}`,
	);

	const pending = render(m, m.makeClient(), undefined);
	assert(
		pending.text.includes(TITLE) &&
			!pending.text.includes('No active alerts') &&
			!pending.text.includes("Couldn't"),
		`a request with no response yet did not render as loading; it rendered: ${pending.text}`,
	);
}

async function load(): Promise<Modules> {
	const react = await loadFromFrontend<ReactModule>('react');
	const server = await loadFromFrontend<ServerRenderModule>('react-dom/server.node');
	const { ApiError } = await loadFromFrontend<Pick<Modules, 'ApiError'>>('./src/api/apiError.ts');
	const { queryClient } = await loadFromFrontend<{
		queryClient: { getDefaultOptions: () => { queries?: Record<string, unknown> } };
	}>('./src/lib/queryClient.ts');
	const tanstack = await loadFromFrontend<{
		QueryClient: new (config: unknown) => TestClient;
		QueryClientProvider: unknown;
	}>('@tanstack/react-query');
	const { useAuthStore } = await loadFromFrontend<{ useAuthStore: Modules['authStore'] }>(
		'./src/stores/authStore.ts',
	);
	const { DashboardWidgetRenderer } = await loadFromFrontend<{
		DashboardWidgetRenderer: unknown;
	}>('./src/pages/dashboards/dashboard-widgets/DashboardWidgetRenderer.tsx');
	/*
	 * The application's own defaults, with `retryOnMount: false` for rendering without a browser: an
	 * errored query refetches on mount and TanStack reports that refetch optimistically as pending,
	 * the instant a user sees before the request fails again. A static render runs no effects, so
	 * that instant would be all this gate saw (the same accommodation test-dashboard-not-found makes).
	 */
	const defaults = queryClient.getDefaultOptions();
	const makeClient = () =>
		new tanstack.QueryClient({
			defaultOptions: { ...defaults, queries: { ...defaults.queries, retryOnMount: false } },
		});
	return {
		ApiError,
		authStore: useAuthStore,
		makeClient,
		QueryClientProvider: tanstack.QueryClientProvider,
		react,
		Renderer: DashboardWidgetRenderer,
		server,
	};
}

/** Run every check and report once. */
async function run(): Promise<void> {
	seedBrowserGlobals('/dashboards/1');
	const m = await load();
	permissionCases(m);
	await responseCases(m);

	if (failures.length === 0) {
		console.log(`[OK] alert-list-widget: ${String(checks)} checks held`);
		process.exit(0);
	}
	console.error(
		`[FAIL] alert-list-widget: ${String(failures.length)} of ${String(checks)} checks failed`,
	);
	for (const failure of failures) console.error(' -', failure);
	process.exit(1);
}

run().catch((err: unknown) => {
	console.error('Fatal error in test-alert-list-widget:', err);
	process.exit(1);
});
