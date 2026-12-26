/**
 * session-cases.ts
 *
 * A session nobody could check, also after a refresh without an answer, a workspace setting that is still being saved, and what a login
 * reports, for `test-bad-request-recovery.ts`.
 */
import {
	type createChecks,
	type FrontendApp,
	loadFromFrontend,
	type TestClient,
	visibleText,
} from './frontend-render.ts';
import { type Component, load, put } from './signed-in-cases.ts';

type ApiErrorClass = new (message: string, status: number) => Error;
type Checks = ReturnType<typeof createChecks>;

/** Answer every request in the same way. */
function stubFetch(answer: (url: string, init?: { body?: string }) => Promise<Response>): void {
	Object.assign(globalThis, {
		document: { cookie: '' },
		fetch: (url: unknown, init?: { body?: string }) => answer(String(url), init),
	});
}

/** Only a refusal ends the session; without an answer, the page offers another try. */
async function uncheckedSession(
	app: FrontendApp,
	ApiError: ApiErrorClass,
	{ assert, says }: Checks,
): Promise<void> {
	const getMe = await load<() => Promise<unknown>>('api/auth.ts', 'getMe');
	const outcome = () =>
		getMe().then(
			(me) => (me === null ? 'no session' : 'a session'),
			() => 'unknown',
		);
	const answer = (status: number) => () =>
		Promise.resolve(Response.json({ data: { id: 7 } }, { status }));
	stubFetch(() => Promise.reject(new TypeError('Failed to fetch')));
	assert((await outcome()) === 'unknown', 'a request without an answer ended the session');
	stubFetch(answer(503));
	assert((await outcome()) === 'unknown', 'a 503 ended the session');
	stubFetch(answer(200));
	assert((await outcome()) === 'a session', 'a good answer gave no session');
	stubFetch(answer(403));
	assert((await outcome()) === 'no session', 'a refused session stayed');

	const ProtectedRoute = await load<Component>(
		'components/auth/ProtectedRoute.tsx',
		'ProtectedRoute',
	);
	const AppShell = await load<Component>('components/layout/AppShell.tsx', 'AppShell');
	const router = await loadFromFrontend<{ Route: Component; Routes: Component }>('react-router');
	const { createElement: h } = app.react;
	const draw = (client: TestClient, guard: Component): string => {
		const page = h(router.Route, { element: 'The page', path: '/' });
		const routes = h(router.Routes, null, h(router.Route, { element: h(guard) }, page));
		return visibleText(app.render(client, routes));
	};
	const key = ['session-check'];
	const failed = ["Couldn't load your account", 'Try again'];
	for (const guard of [ProtectedRoute, AppShell]) {
		for (const error of [new ApiError('Down', 503), new TypeError('Failed to fetch')]) {
			const client = app.makeClient();
			await put(client, key, () => Promise.reject(error));
			says(draw(client, guard), failed, ['The page'], 'an unchecked session was not offered');
		}
	}
	const client = app.makeClient();
	await put(client, key, () => Promise.reject(new ApiError('Down', 503)));
	await put(client, key, () => Promise.resolve(true));
	says(draw(client, ProtectedRoute), ['The page'], failed, 'the page stayed away after a retry');
	const ended = app.makeClient();
	ended.setQueryData(key, false);
	assert(draw(ended, ProtectedRoute) === '', 'an ended session drew something');
}

/** An expired token whose refresh gets no usable answer says nothing about the session. */
async function unansweredRefresh(app: FrontendApp, { assert }: Checks): Promise<void> {
	const getMe = await load<() => Promise<unknown>>('api/auth.ts', 'getMe');
	const listWorkspaces = await load<() => Promise<unknown>>(
		'api/workspaces.ts',
		'listWorkspaces',
	);
	const { location } = (globalThis as unknown as { window: { location: { href: string } } })
		.window;
	const page = location.href;
	/** What a request comes to when it gets a 401 and the refresh gets this. */
	const outcome = (ask: () => Promise<unknown>, refresh: () => Promise<Response>) => {
		stubFetch((url) =>
			url.endsWith('/refresh')
				? refresh()
				: Promise.resolve(Response.json({}, { status: 401 })),
		);
		return ask().then(
			(data) => (data === null ? 'no session' : 'an answer'),
			(err: unknown) => String((err as { status?: number }).status),
		);
	};
	const answer = (status: number) => () => Promise.resolve(Response.json({}, { status }));
	const silent = () => Promise.reject(new TypeError('Failed to fetch'));
	for (const [name, refresh] of [
		['a 429', answer(429)],
		['a 503', answer(503)],
		['no answer', silent],
	] as const) {
		const me = await outcome(getMe, refresh);
		assert(me === '503', `${name} to the refresh made the session check ${me}`);
		const other = await outcome(listWorkspaces, refresh);
		assert(other === '401', `${name} to the refresh made another request ${other}`);
		assert(location.href === page, `${name} to the refresh left the page`);
	}
	for (const status of [401, 403]) {
		const me = await outcome(getMe, answer(status));
		assert(me === 'no session', `a refresh refused with ${String(status)} gave ${me}`);
	}
	assert(location.href === '/login?expired=1', `a refused refresh went to ${location.href}`);
	location.href = page;
	app.signInAs('OPERATOR');
}

/** A second tab can't save over the first one's change. */
async function workspaceTabs(app: FrontendApp, { assert }: Checks): Promise<void> {
	interface Settings {
		isPending: boolean;
		save: (changes: object) => void;
	}
	const useWorkspaceSettings = await load<() => Settings>(
		'pages/workspaces/useWorkspaceSettings.ts',
		'useWorkspaceSettings',
	);
	const router = await loadFromFrontend<{ Route: Component; Routes: Component }>('react-router');
	const { createElement: h } = app.react;
	const client = app.makeClient();
	client.setQueryData(['workspaces'], {
		data: [{ id: 5, name: 'Alpha', settings: { currency: 'EUR' } }],
	});
	/** What a tab of workspace 5 gets when it is drawn now. */
	const openTab = (): Settings => {
		let result: Settings | undefined;
		const Tab = () => {
			result = useWorkspaceSettings();
			return null;
		};
		const route = h(router.Route, { element: h(Tab), path: '/workspaces/:id' });
		app.render(client, h(router.Routes, null, route), '/workspaces/5');
		return result as Settings;
	};
	const sent: { settings: object }[] = [];
	const answers: (() => void)[] = [];
	stubFetch((_url, init) => {
		const body = JSON.parse(init?.body ?? '{}') as { settings: object };
		sent.push(body);
		return new Promise((resolve) => {
			answers.push(() => resolve(Response.json({ data: { id: 5, ...body } })));
		});
	});
	openTab().save({ timezone: 'Europe/Paris' });
	await Bun.sleep(5);
	assert(openTab().isPending, "Branding's Save is on while General is saving");
	answers[0]?.();
	await Bun.sleep(5);
	const branding = openTab();
	assert(!branding.isPending, 'Save stays off after the answer');
	branding.save({ branding: { accentColor: '#112233' } });
	await Bun.sleep(5);
	const expected = {
		branding: { accentColor: '#112233' },
		currency: 'EUR',
		timezone: 'Europe/Paris',
	};
	assert(
		Bun.deepEquals(sent[1]?.settings, expected),
		`the second save sent ${JSON.stringify(sent[1])}`,
	);
	answers[1]?.();
	await Bun.sleep(5);
}

/** The server records a login with a password itself; the app reports only one finished by MFA. */
async function loginEvents(app: FrontendApp, { assert }: Checks): Promise<void> {
	interface Auth {
		completeMfaLogin: (user: object) => void;
		login: (data: { password: string; username: string }) => Promise<{ kind: string }>;
	}
	const useAuth = await load<() => Auth>('hooks/useAuth.ts', 'useAuth');
	const user = { email: 'ann@example.com', id: 7, role: 'OPERATOR', username: 'ann' };
	const asked: string[] = [];
	stubFetch((url) => {
		asked.push(url);
		return Promise.resolve(Response.json({ data: user }));
	});
	const reports = (): number => asked.filter((url) => url.endsWith('/track')).length;
	const { completeMfaLogin, login } = app.runHook(app.makeClient(), useAuth);
	const { kind } = await login({ password: 'a password', username: 'ann' });
	await Bun.sleep(5);
	assert(kind === 'success' && asked.length > 0, `the login ended as ${kind}`);
	assert(reports() === 0, 'a login with a password was reported a second time');
	completeMfaLogin(user);
	await Bun.sleep(5);
	assert(reports() === 1, `a login with MFA was reported ${String(reports())} times`);
}

/**
 * Run every case. They stub `document`, which a page drawn afterwards would take for a browser's.
 *
 * @param app - The application's renderer and query defaults.
 * @param ApiError - The frontend's API error class.
 * @param checks - The calling gate's checks.
 */
export async function sessionCases(
	app: FrontendApp,
	ApiError: ApiErrorClass,
	checks: Checks,
): Promise<void> {
	app.signInAs('OPERATOR');
	await uncheckedSession(app, ApiError, checks);
	await unansweredRefresh(app, checks);
	await workspaceTabs(app, checks);
	await loginEvents(app, checks);
}
