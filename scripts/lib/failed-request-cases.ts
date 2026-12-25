/**
 * failed-request-cases.ts
 *
 * Pages whose own request failed, for `test-dashboard-not-found.ts`. Notifications and Home say that
 * something could not be loaded; they never call that empty, or a matter of access when it isn't.
 */
import {
	type createChecks,
	type FrontendApp,
	loadFromFrontend,
	type TestClient,
	visibleText,
} from './frontend-render.ts';

type ApiErrorClass = new (message: string, status: number) => Error;
type Checks = ReturnType<typeof createChecks>;

/**
 * Draw a page after every request it makes has failed, as in an outage.
 *
 * @param app - The application's renderer and query defaults.
 * @param page - The page component.
 * @param path - Where it is shown.
 * @param error - What each request fails with.
 * @returns The page's text, or the error that took the whole page.
 */
async function drawInOutage(
	app: FrontendApp,
	page: unknown,
	path: string,
	error: Error,
): Promise<string> {
	const client = app.makeClient();
	const original = client.defaultQueryOptions.bind(client);
	const asked = new Map<string, unknown[]>();
	client.defaultQueryOptions = (options) => {
		const { enabled, queryKey } = options;
		if (queryKey && enabled !== false) asked.set(JSON.stringify(queryKey), queryKey);
		return original(options);
	};
	const element = app.react.createElement(page);
	app.render(client, element, path);
	client.defaultQueryOptions = original;
	const queryFn = () => Promise.reject(error);
	for (const queryKey of asked.values()) {
		await client.prefetchQuery({ queryFn, queryKey, retry: false });
	}
	try {
		return visibleText(app.render(client, element, path));
	} catch (err) {
		return `the page was replaced: ${String(err)}`;
	}
}

/**
 * Pages whose own request failed.
 *
 * @param app - The application's renderer and query defaults.
 * @param ApiError - The frontend's API error class.
 * @param checks - The calling gate's checks.
 */
export async function pagesSayWhatIsMissing(
	app: FrontendApp,
	ApiError: ApiErrorClass,
	{ assert, says }: Checks,
): Promise<void> {
	const { NotificationsPage } = await loadFromFrontend<{ NotificationsPage: unknown }>(
		'./src/pages/notifications/NotificationsPage.tsx',
	);
	const { DashboardPage } = await loadFromFrontend<{ DashboardPage: unknown }>(
		'./src/pages/dashboard/DashboardPage.tsx',
	);
	const WORKSPACE = 3;
	app.useWorkspace(WORKSPACE);
	app.signInAs('OPERATOR');
	const failed = async (queryKey: unknown[], status: number): Promise<TestClient> => {
		const client = app.makeClient();
		const queryFn = () => Promise.reject(new ApiError('Refused', status));
		await client.prefetchQuery({ queryFn, queryKey, retry: false });
		return client;
	};
	/** Draw a page, and note the key of the sorted list it asks for. */
	const draw = (client: TestClient, page: unknown, path: string) => {
		let listKey: unknown[] = [];
		const original = client.defaultQueryOptions.bind(client);
		client.defaultQueryOptions = (options) => {
			if (options.queryKey?.includes('createdAt')) listKey = options.queryKey;
			return original(options);
		};
		const text = visibleText(app.render(client, app.react.createElement(page), path));
		return { listKey, text };
	};
	const notifications = (client: TestClient, search: string) =>
		draw(client, NotificationsPage, `/notifications${search}`);

	const FAILED = "Couldn't load your notifications";
	const all = notifications(app.makeClient(), '').listKey;
	const unread = notifications(app.makeClient(), '?read=unread').listKey;
	const stale = notifications(app.makeClient(), '?type=billing&read=unread').listKey;
	assert(all.length > 0, 'the notification list was not found by its key');
	assert(
		JSON.stringify(stale) === JSON.stringify(unread),
		`an unsupported type was sent, or took the read filter with it: ${JSON.stringify(stale)}`,
	);
	for (const status of [400, 500]) {
		const { text } = notifications(await failed(all, status), '');
		says(text, [FAILED, 'Try again'], ['all caught up'], 'a failed list read as an empty one');
	}
	const empty = app.makeClient();
	empty.setQueryData(all, { data: [], total: 0 });
	says(notifications(empty, '').text, ['all caught up'], [FAILED], 'an empty list was a failure');
	const noMatch = app.makeClient();
	noMatch.setQueryData(unread, { data: [], total: 0 });
	const filtered = notifications(noMatch, '?read=unread').text;
	says(filtered, ['Clear filters'], [FAILED, 'all caught up'], 'no match read as no filters');

	const metrics = ['system-dashboard', WORKSPACE];
	const TRENDS = 'Historical Trends';
	const broken = draw(await failed(metrics, 500), DashboardPage, '/dashboard').text;
	const isMissing = ["Couldn't load the current metrics", 'Try again', TRENDS];
	says(broken, isMissing, ['access'], 'Home blamed permissions for a server error');
	const denied = draw(await failed(metrics, 403), DashboardPage, '/dashboard').text;
	says(denied, ['Elevated access required', TRENDS], ["Couldn't"], 'Home lost its 403 message');

	const history = await failed(['metrics-history', 6], 500);
	history.setQueryData(metrics, { metrics: {}, totalUsers: 41 });
	const noTrends = draw(history, DashboardPage, '/dashboard').text;
	const usage = "Couldn't load the resource usage";
	says(noTrends, ['41', usage], [isMissing[0] ?? ''], 'failed trends took the metrics along');

	app.signInAs('ADMIN');
	for (const error of [new ApiError('Down', 500), new TypeError('Failed to fetch')]) {
		const home = await drawInOutage(app, DashboardPage, '/dashboard', error);
		const parts = [
			...isMissing,
			usage,
			"Couldn't load recent activity",
			"Couldn't load alerts",
		];
		says(home, parts, ['No recent activity', 'No active alerts'], 'an outage took Home');
		const list = await drawInOutage(app, NotificationsPage, '/notifications', error);
		const tiles = "Unread — Couldn't load Total — Couldn't load";
		says(list, [FAILED, tiles], ['all caught up'], 'an outage took Notifications');
	}
}
