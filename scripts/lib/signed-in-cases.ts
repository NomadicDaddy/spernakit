/**
 * signed-in-cases.ts
 *
 * What a signed-in user sees, for `test-bad-request-recovery.ts`: metrics that were refused, a user
 * list longer than one page, and navigation, command palette and workspace switcher that follow the
 * right setting.
 *
 * Nothing here opens a menu or runs an effect. Those steps belong in a browser.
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
export type Component = unknown;

interface Store {
	getInitialState: () => Record<string, unknown>;
	getState: () => Record<string, unknown>;
	setState: (state: Record<string, unknown>) => void;
}

type Flags = Record<string, boolean>;

/** What the cases read of a navigation entry. Each app has its own entries. */
interface NavItem {
	featureFlag?: string;
	label: string;
	minRole?: string;
}

/** Set a store's state where a static render reads it as well. */
function setStore(store: Store, state: Record<string, unknown>): void {
	store.setState(state);
	Object.assign(store.getInitialState(), store.getState());
}

/** Load one export of a frontend module. */
export async function load<T>(path: string, name: string): Promise<T> {
	return (await loadFromFrontend<Record<string, T>>(`./src/${path}`))[name] as T;
}

/** Fill one query with an answer, or with a failure. */
export async function put(client: TestClient, queryKey: unknown[], answer: () => Promise<unknown>) {
	await client.prefetchQuery({ queryFn: answer, queryKey, retry: false });
}

/**
 * Load the app shell. It imports the routes, whose browser router asks for the window's history and
 * needs a document to find it. The document goes again, because a static render must not see one.
 */
async function loadShell(): Promise<void> {
	const scope = globalThis as unknown as { document?: object; window: Record<string, unknown> };
	scope.window.history = { replaceState: () => undefined, state: null };
	scope.document = { defaultView: scope.window };
	await load('components/layout/AppShell.tsx', 'AppShell');
	delete scope.document;
}

/** Navigation, palette and switcher each follow their own setting. */
async function navigationSettings(app: FrontendApp, { assert, says }: Checks): Promise<void> {
	type Pages = (flags: Flags | undefined, can: (role?: string) => boolean) => { label: string }[];
	const getPalettePages = await load<Pages>(
		'components/layout/commandPalettePages.ts',
		'getPalettePages',
	);
	const navigation = 'components/layout/navConfig.tsx';
	const navItems = await load<NavItem[]>(navigation, 'navItems');
	const getVisibleNavItems = await load<
		(can: (role?: string) => boolean, flags: Flags) => NavItem[]
	>(navigation, 'getVisibleNavItems');
	const operator = (role?: string) => role === undefined || ['OPERATOR', 'VIEWER'].includes(role);
	const spaced = ({ label }: { label: string }) => ` ${label} `;
	const offered = (flags: Flags | undefined) =>
		getPalettePages(flags, operator).map(spaced).join('|');
	const adminOnly = navItems.filter(({ minRole }) => !operator(minRole)).map(spaced);
	const flagged = navItems.filter(({ featureFlag, minRole }) => featureFlag && operator(minRole));
	const always = getVisibleNavItems(operator, {}).map(spaced);
	assert(always.length > 0, 'the navigation offers an operator nothing without a flag');
	for (const item of flagged) {
		const others = flagged.filter(({ featureFlag }) => featureFlag !== item.featureFlag);
		says(
			offered({ [item.featureFlag as string]: true }),
			[...always, spaced(item), ' Profile '],
			[...adminOnly, ...others.map(spaced), ' Settings: '],
			`an operator with ${item.label} switched on`,
		);
	}
	const hidden = [...adminOnly, ...flagged.map(spaced), ' Settings: '];
	says(offered({}), always, hidden, 'every flag switched off');
	says(offered(undefined), always, hidden, 'flags that are not known yet');

	const { createElement: h } = app.react;
	const Switcher = await load<Component>(
		'components/workspace/WorkspaceSwitcher.tsx',
		'WorkspaceSwitcher',
	);
	const sidebar = await load<Store>('stores/sidebarStore.ts', 'useSidebarStore');
	const client = app.makeClient();
	const names = ['Alpha', 'Beta'].map((name, id) => ({ id: id + 1, name }));
	client.setQueryData(['workspaces'], { data: names });
	app.useWorkspace(2);
	for (const collapsed of [true, false]) {
		setStore(sidebar, { collapsed });
		const full = visibleText(app.render(client, h(Switcher, { presentation: 'full' })));
		assert(full === 'Beta', `the top bar's switcher reads "${full}"`);
	}
	const icon = app.render(client, h(Switcher, { presentation: 'icon' }));
	assert(visibleText(icon) === '', 'the narrow switcher shows a name');
	assert(/aria-label="[^"]*Beta"/.test(icon), 'the narrow switcher has no name');

	const Badge = await load<Component>(
		'pages/settings/users/UserStatusBadge.tsx',
		'UserStatusBadge',
	);
	const later = new Date(Date.now() + 60_000).toISOString();
	const isReached = (failedLoginAttempts: number, lockedUntil: null | string) =>
		app.render(client, h(Badge, { failedLoginAttempts, lockedUntil })).includes('tabindex="0"');
	assert(isReached(9, later), 'Tab passes the locked badge');
	assert(isReached(2, null), 'Tab passes the failed attempts badge');
	assert(!isReached(0, null), 'Tab stops at the Active badge, which has no tooltip');
}

/** On a first visit the shell waits for the user's own layout, and shows that one. */
async function firstVisit(app: FrontendApp, { assert, says }: Checks): Promise<void> {
	const AppShell = await load<Component>('components/layout/AppShell.tsx', 'AppShell');
	const layout = await load<Store>('stores/layoutStore.ts', 'useLayoutStore');
	const draw = async (settings?: () => Promise<unknown>): Promise<string> => {
		const client = app.makeClient();
		client.setQueryData(['session-check'], true);
		client.setQueryData(['app-features'], { data: { defaultLayoutMode: 'topbar' } });
		if (settings) await put(client, ['user-ui-settings'], settings);
		return app.render(client, app.react.createElement(AppShell));
	};
	setStore(layout, { isLayoutKnown: false });
	assert((await draw()) === '', 'a layout was drawn before the settings arrived');
	const failed = visibleText(await draw(() => Promise.reject(new Error('Down'))));
	const [first] = await load<NavItem[]>('components/layout/navConfig.tsx', 'navItems');
	says(failed, [String(first?.label)], [], 'settings that cannot be read left an empty page');
	(layout.getState().setLayoutMode as (mode: string) => void)('sidebar');
	Object.assign(layout.getInitialState(), layout.getState());
	assert((await draw()).includes('Collapse sidebar'), 'the default replaced the saved sidebar');
}

/** A refused request is not a count of zero, and no user is out of reach. */
async function analytics(
	app: FrontendApp,
	ApiError: ApiErrorClass,
	{ assert, says }: Checks,
): Promise<void> {
	const Stats = await load<Component>(
		'pages/analytics/DashboardStatsSection.tsx',
		'DashboardStatsSection',
	);
	const key = ['business-metrics-dashboard', 30];
	const draw = (client: TestClient) =>
		visibleText(app.render(client, app.react.createElement(Stats, { days: 30 })));
	const FAILED = "Couldn't load the metrics";
	const refused = app.makeClient();
	await put(refused, key, () => Promise.reject(new ApiError('Refused', 403)));
	const parts = ['Total Events', 'Top Features'];
	says(draw(refused), [FAILED, 'Try again'], parts, 'refused metrics read as zeros');
	const zeros = app.makeClient();
	zeros.setQueryData(key, {
		conversionRates: { fileUploads: 0, registrations: 0, workspaceCreations: 0 },
		dailyActiveUsers: 0,
		monthlyActiveUsers: 0,
		topFeatures: [],
		totalEvents: 0,
	});
	says(draw(zeros), [...parts, 'Total Events 0'], [FAILED], 'real zeros were not shown');

	interface Search {
		page: number;
		pageCount: number;
		setPage: (page: number) => void;
		setSearch: (value: string) => void;
		users: { id: number }[];
	}
	const useUserSearch = await load<() => Search>(
		'pages/analytics/useUserSearch.ts',
		'useUserSearch',
	);
	const users = Array.from({ length: 101 }, (_, i) => ({ id: i + 1, username: `user${i + 1}` }));
	const client = app.makeClient();
	const seed = (page: number, search: string, found: { id: number }[]) =>
		client.setQueryData(['users', 'activity', { limit: 20, page, search }], {
			data: found.slice((page - 1) * 20, page * 20),
			total: found.length,
		});
	for (const page of [1, 2, 6]) seed(page, '', users);
	seed(1, 'user101', users.slice(100));
	/** Take one step during the first render and return what the hook settles on. */
	const after = (...steps: ((search: Search) => void)[]): Search => {
		const results: Search[] = [];
		app.runHook(client, () => {
			const result = useUserSearch();
			const step = steps[results.length];
			results.push(result);
			step?.(result);
			return result;
		});
		return results.at(-1) as Search;
	};
	const ids = ({ page, pageCount, users: found }: Search) =>
		`${page}/${pageCount}: ${found[0]?.id}-${found.at(-1)?.id}`;
	const pages = [after(), after((s) => s.setPage(2)), after((s) => s.setPage(6))].map(ids);
	assert(
		pages.join() === '1/6: 1-20,2/6: 21-40,6/6: 101-101',
		`the pages of 101 users are ${pages.join()}`,
	);
	const found = ids(
		after(
			(s) => s.setPage(2),
			(s) => s.setSearch('user101'),
		),
	);
	assert(found === '1/1: 101-101', `a search from page 2 gives ${found}`);
}

/**
 * Run every case.
 *
 * @param app - The application's renderer and query defaults.
 * @param ApiError - The frontend's API error class.
 * @param checks - The calling gate's checks.
 */
export async function signedInPages(
	app: FrontendApp,
	ApiError: ApiErrorClass,
	checks: Checks,
): Promise<void> {
	app.signInAs('OPERATOR');
	await loadShell();
	await navigationSettings(app, checks);
	await firstVisit(app, checks);
	await analytics(app, ApiError, checks);
}
