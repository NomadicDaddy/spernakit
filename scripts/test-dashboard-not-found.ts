#!/usr/bin/env bun
/**
 * Regression coverage for a deleted dashboard's not-found state
 * (NOT-FOUND in `.aidd/features/custom-dashboard-page` and `error-boundaries-and-404-page`).
 *
 * The defect this gate was written for: opening `/dashboards/:id` for a dashboard that had been
 * deleted spent three retries with exponential backoff on a 404 that was already final, then threw
 * it past the page's own not-found branch into the error boundary. What the user saw for those
 * seven seconds was a skeleton, and what they saw afterwards was a generic failure rather than the
 * page naming the thing that was missing and offering the way back to the list.
 *
 * The property under test is that a 404 is an answer rather than a failure, and that the rule lives
 * in the query client where every page inherits it. The gate drives the real API client against a
 * stubbed 404, renders the real page, and reads the text a user would see. It also holds the other
 * half of the contract: an error that is genuinely unexpected still throws, and the boundary that
 * catches it still renders something readable and recoverable.
 *
 * It also holds that the next write starts from the answer to the last one, that a new share link is
 * live at once, that Email settings ask for the status again, and that pages say what failed to load.
 *
 * Runs in process. Nothing here touches the network, the database, or a browser.
 */
import { pagesSayWhatIsMissing } from './lib/failed-request-cases.ts';
import {
	createChecks,
	type FrontendApp,
	loadFromFrontend,
	loadFrontendApp,
	seedBrowserGlobals,
	type ServerRenderModule,
	stubWrites,
	visibleText,
} from './lib/frontend-render.ts';

const DASHBOARD_ID = 4242;
const DASHBOARD_PATH = `/dashboards/${String(DASHBOARD_ID)}`;

const checks = createChecks('dashboard-not-found');
const { assert, finish, says } = checks;

type ApiErrorClass = new (message: string, status: number) => Error;

interface QueryDefaults {
	queries?: {
		retry?: (failureCount: number, error: Error) => boolean;
		throwOnError?: (error: Error) => boolean;
	};
}
interface DefaultOptionsHolder {
	getDefaultOptions: () => QueryDefaults;
}

/**
 * Answer every request with the 404 envelope the dashboards routes actually return.
 *
 * @returns The URLs the frontend asked for, in order, so the gate can prove it asked once.
 */
function stubNotFoundFetch(): string[] {
	const requested: string[] = [];
	const scope = globalThis as unknown as Record<string, unknown>;
	scope.fetch = (input: unknown): Promise<Response> => {
		requested.push(String(input));
		return Promise.resolve(
			new Response(
				JSON.stringify({
					code: 'RESOURCE_NOT_FOUND',
					error: 'Not Found',
					message: 'Dashboard not found',
				}),
				{ headers: { 'Content-Type': 'application/json' }, status: 404 },
			),
		);
	};
	return requested;
}

/**
 * Assert the shared rule directly, so the contract holds even where no page has consumed it yet.
 *
 * @param ApiError - The frontend's API error class.
 * @param queryClient - The application's configured query client.
 */
function sharedRule(ApiError: ApiErrorClass, queryClient: DefaultOptionsHolder): void {
	const queries = queryClient.getDefaultOptions().queries;
	const retry = queries?.retry;
	const throwOnError = queries?.throwOnError;
	if (typeof retry !== 'function' || typeof throwOnError !== 'function') {
		assert(false, 'the query client no longer declares retry and throwOnError as functions');
		return;
	}

	const notFound = new ApiError('Dashboard not found', 404);
	assert(!retry(0, notFound), 'a 404 must not be retried: the answer will not change');
	assert(
		!throwOnError(notFound),
		'a 404 must not be thrown: the page that asked owns the not-found message',
	);
	assert(
		throwOnError(new ApiError('Internal Server Error', 500)),
		'a 500 must still reach the error boundary',
	);
	assert(
		!throwOnError(new ApiError('Access denied', 403)),
		'a 403 must still be left to the page, as it was before',
	);
}

/**
 * Render the real dashboard detail page against a 404 and read what a user would see.
 *
 * @param app - The application's renderer and query defaults.
 */
async function notFoundPage(app: FrontendApp): Promise<void> {
	const { react } = app;
	const requested = stubNotFoundFetch();
	const { Route, Routes } = await loadFromFrontend<Record<string, unknown>>('react-router');
	const { getDashboard } = await loadFromFrontend<{
		getDashboard: (id: number) => Promise<unknown>;
	}>('./src/api/dashboards.ts');
	const { CustomDashboardPage } = await loadFromFrontend<{ CustomDashboardPage: unknown }>(
		'./src/pages/dashboards/CustomDashboardPage.tsx',
	);

	// The retry rule and the throw rule come from the application's real defaults, untouched.
	const client = app.makeClient();
	await client.prefetchQuery({
		queryFn: () => getDashboard(DASHBOARD_ID),
		queryKey: ['dashboard', DASHBOARD_ID],
	});

	assert(
		requested.length === 1,
		`the 404 was fetched ${String(requested.length)} times; a final answer is asked for once`,
	);

	let markup: string;
	try {
		const element = react.createElement(CustomDashboardPage, null);
		const page = react.createElement(Route, { element, path: '/dashboards/:id' });
		markup = app.render(client, react.createElement(Routes, null, page), DASHBOARD_PATH);
	} catch (err) {
		assert(false, `the page threw instead of rendering its not-found state: ${String(err)}`);
		return;
	}

	const text = visibleText(markup);
	assert(text.includes('Dashboard not found'), `the page did not say what is missing: ${text}`);
	assert(
		markup.includes('href="/dashboards"'),
		'the not-found state did not offer a way back to the dashboard list',
	);
}

/**
 * Two writes in a row, the second before any refetch: it must build on what the first one saved.
 * Every save replaces all widget ids, so removing by an id from before it must send nothing.
 *
 * @param app - The application's renderer and query defaults.
 */
async function secondWriteKeepsTheFirst(app: FrontendApp): Promise<void> {
	interface Writes {
		handleRemoveWidget: (id: number) => void;
		handleSave: () => void;
	}
	const { useDashboardWidgets } = await loadFromFrontend<{
		useDashboardWidgets: (options: Record<string, unknown>) => Writes;
	}>('./src/hooks/dashboards/useDashboardWidgets.ts');
	let nextId = 20;
	const sent = stubWrites(({ widgets }) => ({
		id: DASHBOARD_ID,
		name: 'Ops',
		widgets: widgets.map((widget) => ({ ...widget, id: nextId++ })),
	}));
	const key = ['dashboard', DASHBOARD_ID];
	const client = app.makeClient();
	client.setQueryData(key, { data: { id: DASHBOARD_ID, widgets: [{ id: 1 }, { id: 2 }] } });
	const writes = (): Writes => {
		const { data: dashboard } = client.getQueryData(key) as { data: object };
		const options = { dashboard, dashboardId: DASHBOARD_ID, dashboardName: 'Ops' };
		const layout = { layoutMap: new Map(), onSaveSuccess: () => undefined };
		return app.runHook(client, () => useDashboardWidgets({ ...options, ...layout }));
	};

	writes().handleRemoveWidget(1);
	await Bun.sleep(20);
	writes().handleSave();
	await Bun.sleep(20);
	const counts = sent.map((body) => body.widgets.length).join();
	assert(counts === '1,1', `a second write brought a removed widget back; it sent ${counts}`);
	writes().handleRemoveWidget(2);
	await Bun.sleep(20);
	assert(sent.length === 2, 'removing a widget by an id from before a save must send nothing');
}

/**
 * A link that was just created is live, whatever a slower read from before it goes on to say.
 *
 * @param app - The application's renderer and query defaults.
 */
async function shareAnswerWins(app: FrontendApp): Promise<void> {
	const { useDashboardShare } = await loadFromFrontend<{
		useDashboardShare: (options: Record<string, unknown>) => { share: () => void };
	}>('./src/hooks/dashboards/useDashboardShare.ts');
	const shareExpiresAt = '2027-01-24T12:00:00.000Z';
	stubWrites(() => ({ shareExpiresAt, shareToken: 'abc' }));
	const key = ['dashboard-share', DASHBOARD_ID];
	const client = app.makeClient();
	const inactive = { data: { expiresAt: null, isActive: false } };
	const slowRead = client.prefetchQuery({
		queryFn: () => Bun.sleep(60).then(() => inactive),
		queryKey: key,
	});
	const urls: string[] = [];
	const options = { dashboardId: DASHBOARD_ID, enabled: true };
	const onShared = (url: string) => urls.push(url);
	app.runHook(client, () => useDashboardShare({ ...options, onShared })).share();
	await slowRead;
	await Bun.sleep(80);
	const held = JSON.stringify(client.getQueryData(key));
	const live = JSON.stringify({ data: { expiresAt: shareExpiresAt, isActive: true } });
	assert(urls.length === 1 && held === live, `a new share link was not live: ${held}`);
}

/**
 * Prove the boundary still answers an unexpected error with text a user can read and act on.
 *
 * A static render does not run class error boundaries, so the fallback is driven the way React
 * would drive it: derive the error state, then render the instance. Both branches of the
 * boundary's message are covered, because an empty boundary is the defect wherever it appears.
 *
 * @param server - React's static markup renderer.
 * @param ApiError - The frontend's API error class.
 */
async function boundaryStillSpeaks(
	server: ServerRenderModule,
	ApiError: ApiErrorClass,
): Promise<void> {
	const { ErrorBoundary } = await loadFromFrontend<{
		ErrorBoundary: {
			getDerivedStateFromError: (error: Error) => unknown;
			new (props: unknown): { render: () => unknown; state: unknown };
		};
	}>('./src/components/shared/ErrorBoundary.tsx');

	for (const error of [new ApiError('Internal Server Error', 500), new Error('unexpected')]) {
		const boundary = new ErrorBoundary({ children: null });
		boundary.state = ErrorBoundary.getDerivedStateFromError(error);
		const text = visibleText(server.renderToStaticMarkup(boundary.render()));
		const shown = ['Something went wrong', 'Try Again'];
		says(text, shown, [], `the boundary lost its message for ${error.constructor.name}`);
	}
}

/** The server records every test send, a failed one included, before it answers. */
async function emailStatusIsReadAgain(app: FrontendApp): Promise<void> {
	type Write = { mutateAsync: (input: object) => Promise<unknown> };
	const { useEmailSettings } = await loadFromFrontend<{
		useEmailSettings: () => { testMutation: Write; updateMutation: Write };
	}>('./src/hooks/settings/useEmailSettings.ts');
	const KEY = ['email-status'];
	const check = async (name: 'testMutation' | 'updateMutation', status: number) => {
		const client = app.makeClient();
		client.setQueryData(KEY, { data: { canSend: false, configured: false } });
		const answer = () => Promise.resolve(Response.json({ data: null }, { status }));
		Object.assign(globalThis, { document: { cookie: '' }, fetch: answer });
		const write = app.runHook(client, useEmailSettings)[name];
		await write.mutateAsync({}).catch(() => undefined);
		const isAskedAgain = client.getQueryState(KEY)?.isInvalidated === true;
		assert(isAskedAgain, `${name} answered ${String(status)} and left the old email status`);
	};
	await check('updateMutation', 200);
	await check('testMutation', 200);
	await check('testMutation', 500);
}

/** Run every check and report once. */
async function run(): Promise<void> {
	seedBrowserGlobals(DASHBOARD_PATH);
	const app = await loadFrontendApp();
	const server = await loadFromFrontend<ServerRenderModule>('react-dom/server.node');
	type Errors = { ApiError: ApiErrorClass };
	const { ApiError } = await loadFromFrontend<Errors>('./src/api/apiError.ts');
	const { queryClient } = await loadFromFrontend<{ queryClient: DefaultOptionsHolder }>(
		'./src/lib/queryClient.ts',
	);
	sharedRule(ApiError, queryClient);
	await notFoundPage(app);
	// Before the cases that stub a document, which these pages would take for a browser's.
	await pagesSayWhatIsMissing(app, ApiError, checks);
	await secondWriteKeepsTheFirst(app);
	await shareAnswerWins(app);
	await emailStatusIsReadAgain(app);
	await boundaryStillSpeaks(server, ApiError);
	finish();
}

run().catch((err: unknown) => {
	console.error('Fatal error in test-dashboard-not-found:', err);
	process.exit(1);
});
