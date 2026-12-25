#!/usr/bin/env bun
/**
 * Regression coverage for the custom dashboard Alert List widget
 * (audit-techdebt-1795851917-custom-dashboard-alert-list-always-reports-no-active-alerts), and for
 * what Home says about alerts, metrics and unread notifications.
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
 * Home has the same kind of defect in three places: an unknown state must not read as a healthy
 * one. A failed or paused alert request is not "No active alerts", a viewer with no workspace does
 * not have zero active connections, and the unread card shows the count the bell shows. The same
 * holds for a CPU nobody has measured yet, for Roles counts, and for an audit log still loading.
 *
 * Runs in process. Nothing here touches the network, the database, or a browser.
 */
import {
	createChecks,
	type FrontendApp,
	loadFromFrontend,
	loadFrontendApp,
	seedBrowserGlobals,
	type TestClient,
	visibleText,
} from './lib/frontend-render.ts';

const KEY = ['health-history'];
const ACTIVE = 'Disk space is below 10% free';
const RESOLVED = 'Memory heap recovered earlier';
const TITLE = 'System alerts';

const { assert, finish, says } = createChecks('alert-list-widget');

interface Modules extends FrontendApp {
	ActiveAlerts: unknown;
	ApiError: new (message: string, status: number) => Error;
	AuditLogsTab: unknown;
	DashboardPage: unknown;
	Renderer: unknown;
	RolesTab: unknown;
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
 * Render one Alert List through the real renderer and report its text and the query's `enabled`.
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
	const markup = m.render(client, m.react.createElement(m.Renderer, props));
	return { enabled, text: visibleText(markup) };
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
	const isEnabled = (enabled: unknown[], expected: boolean) =>
		enabled.length > 0 && enabled.every((e) => e === expected);

	m.signInAs('ADMIN');
	const admin = render(m, populated(m), undefined);
	const row = [ACTIVE, 'Critical', 'disk_space'];
	says(admin.text, row, [], 'an ADMIN private view did not list the active alert in full');
	says(admin.text, [], [RESOLVED], 'a resolved alert was listed as active');
	says(admin.text, [], ['No active alerts'], 'an all-clear was shown while an alert was active');
	assert(isEnabled(admin.enabled, true), 'the ADMIN private query was not enabled');

	const HIDDEN = ['Alerts are not shown in this view'];
	const shared = render(m, populated(m), false);
	says(
		shared.text,
		HIDDEN,
		[ACTIVE, 'disk_space'],
		'a public view showed alerts from a warm cache',
	);
	assert(isEnabled(shared.enabled, false), 'a public view enabled the query');

	m.signInAs('MANAGER');
	const manager = render(m, populated(m), undefined);
	says(manager.text, HIDDEN, [ACTIVE, 'disk_space'], 'a MANAGER saw alerts from a warm cache');
	assert(isEnabled(manager.enabled, false), 'a MANAGER view enabled the query');
}

async function failedClient(m: Modules): Promise<TestClient> {
	const client = m.makeClient();
	await client.prefetchQuery({
		queryFn: () => Promise.reject(new m.ApiError('Internal Server Error', 500)),
		queryKey: KEY,
		retry: false,
	});
	return client;
}

async function responseCases(m: Modules): Promise<void> {
	m.signInAs('ADMIN');
	const clear = m.makeClient();
	clear.setQueryData(KEY, history([alert(2, RESOLVED, '2026-11-28T12:05:00.000Z', 'warn')]));
	const empty = render(m, clear, undefined).text;
	says(empty, ['No active alerts'], [RESOLVED], 'no unresolved alert did not read as all clear');

	const error = render(m, await failedClient(m), undefined).text;
	says(error, ["Couldn't load alerts"], ['No active alerts'], 'a failed request hid its error');

	const pending = render(m, m.makeClient(), undefined).text;
	says(
		pending,
		[TITLE],
		['No active alerts', "Couldn't"],
		'an unanswered request was not loading',
	);
}

/** The alert card on Home: all clear only after a successful answer. */
async function homeAlertCases(m: Modules): Promise<void> {
	const read = (client: TestClient) =>
		visibleText(m.render(client, m.react.createElement(m.ActiveAlerts, null)));

	const failed = read(await failedClient(m));
	const isHonest = failed.includes("Couldn't load alerts") && !failed.includes('No active');
	assert(isHonest, `Home did not say that its alerts failed to load: ${failed}`);

	m.setOnline(false);
	const paused = read(m.makeClient());
	m.setOnline(true);
	assert(paused.includes('Loading'), `Home did not show a paused request as loading: ${paused}`);

	const clear = m.makeClient();
	clear.setQueryData(KEY, history([alert(2, RESOLVED, '2026-11-28T12:05:00.000Z', 'warn')]));
	assert(read(clear).includes('No active alerts'), 'Home did not report an all clear');
	const active = read(populated(m));
	const isRight = active.includes(ACTIVE) && !active.includes(RESOLVED);
	assert(isRight, `Home did not list just the active alert; it rendered: ${active}`);
}

/** The metric cards on Home: whose numbers they are, and which unread count they show. */
function homeScopeCases(m: Modules): void {
	const NO_WORKSPACE = 'No active workspace';
	const read = (role: string, workspaceId: null | number, seed: (c: TestClient) => void) => {
		m.signInAs(role);
		m.useWorkspace(workspaceId);
		const client = m.makeClient();
		seed(client);
		return visibleText(m.render(client, m.react.createElement(m.DashboardPage, null)));
	};
	const seedMetrics = (
		client: TestClient,
		workspaceId: null | number,
		unread?: number,
		cpuUsage: null | number = 0,
	) => {
		client.setQueryData(['system-dashboard', workspaceId], {
			auditEvents: 0,
			metrics: { activeConnections: 0, cpuUsage, memoryUsage: 0, requestCount: 0 },
			systemHealth: 'healthy',
			totalUsers: 1,
		});
		if (unread === undefined) return;
		client.setQueryData(['unread-count', workspaceId], { data: { count: unread } });
	};

	const none = read('OPERATOR', null, (c) => c.setQueryData(['workspaces'], { data: [] }));
	const isEmpty = none.includes(NO_WORKSPACE) && !none.includes('Active Connections');
	assert(isEmpty, `Home drew metrics for an OPERATOR without a workspace: ${none}`);
	const waiting = read('OPERATOR', null, () => undefined);
	assert(!waiting.includes(NO_WORKSPACE), 'Home denied a workspace before the list had loaded');
	const zero = read('OPERATOR', 3, (c) => seedMetrics(c, 3, 41));
	assert(
		zero.includes('Active Connections 0') && zero.includes('Unread Notifications 41'),
		`Home did not show a real zero and the bell's unread count; it rendered: ${zero}`,
	);
	assert(zero.includes('CPU Usage 0%'), `a measured zero did not read as 0%: ${zero}`);
	const unmeasured = read('OPERATOR', 3, (c) => seedMetrics(c, 3, 0, null));
	assert(unmeasured.includes('CPU Usage No data'), `an unmeasured CPU read as: ${unmeasured}`);
	const uncounted = read('OPERATOR', 3, (c) => seedMetrics(c, 3));
	assert(!uncounted.includes('Unread Notifications 0'), 'an unknown unread count read as zero');
	const global = read('SYSOP', null, (c) => seedMetrics(c, null, 2));
	const isWhole = global.includes('Active Connections 0') && global.includes('Notifications 2');
	assert(isWhole, `Home did not show the whole system to a SYSOP: ${global}`);
}

/** Settings: role counts come from each role's own total, and a loading log keeps its filters. */
async function settingsCases(m: Modules): Promise<void> {
	m.signInAs('SYSOP');
	m.useWorkspace(3);
	// 100 viewers fill the first unfiltered page; the only SYSOP comes after them.
	const totals: Record<string, number> = { SYSOP: 1, VIEWER: 100 };
	const answer = (input: unknown) => {
		const role = new URL(String(input)).searchParams.get('role') ?? '';
		return Promise.resolve(Response.json({ data: [], total: totals[role] ?? 0 }));
	};
	Object.assign(globalThis, { fetch: answer });
	const { countUsersByRole } = await loadFromFrontend<{
		countUsersByRole: (roles: string[]) => Promise<unknown>;
	}>('./src/api/users.ts');
	const client = m.makeClient();
	const counts = await countUsersByRole(['SYSOP', 'ADMIN', 'VIEWER']);
	client.setQueryData(['users', 'role-counts'], counts);
	const roles = visibleText(m.render(client, m.react.createElement(m.RolesTab, null)));
	const expected = [
		'Level 5 1 user ',
		'Level 4 0 users',
		'Level 1 100 users',
		'Count unavailable',
	];
	says(roles, expected, [], 'Roles did not count beyond the first page');

	const log = m.render(m.makeClient(), m.react.createElement(m.AuditLogsTab, null));
	const hasFilters = log.includes('Search audit logs') && log.includes('Filter by method');
	assert(hasFilters, 'a loading audit log took its search field and filters away');
	const isLoading = log.includes('Loading…') && !log.includes('No audit entries yet');
	assert(isLoading, 'a loading audit log did not say so, or called itself empty');
}

/** Run every check and report once. */
async function run(): Promise<void> {
	seedBrowserGlobals('/dashboards/1');
	const { ApiError } = await loadFromFrontend<Pick<Modules, 'ApiError'>>('./src/api/apiError.ts');
	const { DashboardWidgetRenderer: Renderer } = await loadFromFrontend<{
		DashboardWidgetRenderer: unknown;
	}>('./src/pages/dashboards/dashboard-widgets/DashboardWidgetRenderer.tsx');
	const { ActiveAlerts } = await loadFromFrontend<Pick<Modules, 'ActiveAlerts'>>(
		'./src/pages/dashboard/sections/ActiveAlerts.tsx',
	);
	const { DashboardPage } = await loadFromFrontend<Pick<Modules, 'DashboardPage'>>(
		'./src/pages/dashboard/DashboardPage.tsx',
	);
	const settings = {
		...(await loadFromFrontend<Pick<Modules, 'AuditLogsTab'>>(
			'./src/pages/settings/audit/AuditLogsTab.tsx',
		)),
		...(await loadFromFrontend<Pick<Modules, 'RolesTab'>>(
			'./src/pages/settings/roles/RolesTab.tsx',
		)),
	};
	const home = { ActiveAlerts, ApiError, DashboardPage, Renderer };
	const m = { ...(await loadFrontendApp()), ...home, ...settings };
	permissionCases(m);
	await responseCases(m);
	await homeAlertCases(m);
	homeScopeCases(m);
	await settingsCases(m);
	finish();
}

run().catch((err: unknown) => {
	console.error('Fatal error in test-alert-list-widget:', err);
	process.exit(1);
});
