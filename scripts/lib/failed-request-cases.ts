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
}
