/**
 * frontend-render.ts
 *
 * Enough of a browser for a gate under `scripts/` to import the frontend source tree and render a
 * page to static markup. React lives in `frontend/node_modules`, out of reach by name, and the
 * source tree reads Vite `define` globals at import time; both are handled here.
 *
 * This is not a DOM. Nothing here runs effects, lays anything out, or dispatches an event, so
 * anything about interaction belongs in a crawl.
 */
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const frontendDir = join(repoRoot, 'frontend');

/** The slice of React a static render needs. */
export interface ReactModule {
	createElement: (
		type: unknown,
		props?: null | Record<string, unknown>,
		...children: unknown[]
	) => unknown;
}

/** The slice of `react-dom/server` a static render needs. */
export interface ServerRenderModule {
	renderToStaticMarkup: (element: unknown) => string;
}

interface MemoryStorage {
	clear: () => void;
	getItem: (key: string) => null | string;
	key: (index: number) => null | string;
	length: number;
	removeItem: (key: string) => void;
	setItem: (key: string, value: string) => void;
}

/** An in-memory stand-in for `localStorage` / `sessionStorage`. */
function createStorage(): MemoryStorage {
	const entries = new Map<string, string>();
	return {
		clear: () => entries.clear(),
		getItem: (key) => entries.get(key) ?? null,
		key: (index) => [...entries.keys()][index] ?? null,
		get length() {
			return entries.size;
		},
		removeItem: (key) => {
			entries.delete(key);
		},
		setItem: (key, value) => {
			entries.set(key, value);
		},
	};
}

/**
 * Seed the globals the frontend expects from Vite and from a browser.
 *
 * The app slug comes from the same `defaults.json` the Vite config reads, so a derived app gets its
 * own value rather than the template's. Call this before importing anything under `frontend/src`:
 * `storageKeys.ts` reads `__APP_SLUG__` while it is being evaluated, and the API client builds every
 * request URL against `window.location.origin`.
 *
 * @param pathname - The path the page under test is being rendered at.
 */
export function seedBrowserGlobals(pathname: string): void {
	const defaults = JSON.parse(
		readFileSync(join(repoRoot, 'backend', 'src', 'config', 'defaults.json'), 'utf8'),
	) as { app?: { name?: string; slug?: string }; security?: { csrfCookieName?: string } };
	const slug = defaults.app?.slug ?? 'app';
	const scope = globalThis as unknown as Record<string, unknown>;

	scope.__APP_NAME__ = defaults.app?.name ?? 'Application';
	scope.__APP_SLUG__ = slug;
	scope.__APP_VERSION__ = '0.0.0';
	scope.__BACKEND_PORT__ = 0;
	scope.__CSRF_COOKIE_NAME__ = defaults.security?.csrfCookieName ?? `${slug}_csrf`;

	scope.localStorage = createStorage();
	scope.sessionStorage = createStorage();
	scope.window = {
		addEventListener: () => undefined,
		localStorage: scope.localStorage,
		location: { href: `http://localhost${pathname}`, origin: 'http://localhost', pathname },
		matchMedia: () => ({
			addEventListener: () => undefined,
			matches: false,
			removeEventListener: () => undefined,
		}),
		removeEventListener: () => undefined,
		sessionStorage: scope.sessionStorage,
	};
}

/**
 * Load a module the way the frontend would, resolving from the frontend workspace.
 *
 * Resolving there rather than from `scripts/` is what makes React importable at all, and it is also
 * what guarantees the gate and the component under test share one React and one query client. Two
 * copies of either would fail in ways that look like the component's fault.
 *
 * @param specifier - A package name, or a path relative to the frontend workspace.
 * @returns The loaded module.
 */
export async function loadFromFrontend<T>(specifier: string): Promise<T> {
	const path = specifier.startsWith('.')
		? join(frontendDir, specifier)
		: Bun.resolveSync(specifier, frontendDir);
	return (await import(path)) as T;
}

interface QueryOptions {
	enabled?: unknown;
	queryKey?: unknown[];
}

/** The slice of a TanStack query client the gates read, seed and render with. */
export interface TestClient {
	defaultQueryOptions: (options: QueryOptions) => unknown;
	getQueryData: (key: unknown[]) => unknown;
	getQueryState: (key: unknown[]) => { isInvalidated: boolean } | undefined;
	prefetchQuery: (options: {
		queryFn: () => Promise<unknown>;
		queryKey: unknown[];
		retry?: boolean;
	}) => Promise<void>;
	setQueryData: (key: unknown[], data: unknown) => void;
}

interface Store {
	getInitialState: () => Record<string, unknown>;
	getState: () => Record<string, unknown>;
	setState: (state: Record<string, unknown>) => void;
}

/** The application's own components and stores, with a query cache the gate controls. */
export interface FrontendApp {
	makeClient: () => TestClient;
	react: ReactModule;
	/** Render inside a router, at `path`, with this client. */
	render: (client: TestClient, element: unknown, path?: string) => string;
	/** What a hook returns, taken from one render. Mutations it returns can be called. */
	runHook: <T>(client: TestClient, hook: () => T) => T;
	setOnline: (isOnline: boolean) => void;
	signInAs: (role: string) => void;
	useWorkspace: (id: null | number) => void;
}

/**
 * Load the application's stores, query defaults and renderer. Call `seedBrowserGlobals` first.
 *
 * @returns The loaded pieces.
 */
export async function loadFrontendApp(): Promise<FrontendApp> {
	const react = await loadFromFrontend<ReactModule>('react');
	const server = await loadFromFrontend<ServerRenderModule>('react-dom/server.node');
	const { queryClient } = await loadFromFrontend<{
		queryClient: { getDefaultOptions: () => { queries?: Record<string, unknown> } };
	}>('./src/lib/queryClient.ts');
	const tanstack = await loadFromFrontend<{
		onlineManager: { setOnline: (isOnline: boolean) => void };
		QueryClient: new (config: unknown) => TestClient;
		QueryClientProvider: unknown;
	}>('@tanstack/react-query');
	const { MemoryRouter } = await loadFromFrontend<{ MemoryRouter: unknown }>('react-router');
	const { useAuthStore } = await loadFromFrontend<{ useAuthStore: Store }>(
		'./src/stores/authStore.ts',
	);
	const { useWorkspaceStore } = await loadFromFrontend<{ useWorkspaceStore: Store }>(
		'./src/stores/workspaceStore.ts',
	);
	/*
	 * The application's own defaults, with `retryOnMount: false` for rendering without a browser: an
	 * errored query refetches on mount and TanStack reports that refetch optimistically as pending,
	 * the instant a user sees before the request fails again. A static render runs no effects, so
	 * that instant would be all a gate saw.
	 */
	const defaults = queryClient.getDefaultOptions();
	/*
	 * A static render reads a zustand store's initial snapshot rather than its live state, so the
	 * state is copied there too; in a browser the live state is what is read.
	 */
	function setStore(store: Store, state: Record<string, unknown>): void {
		store.setState(state);
		Object.assign(store.getInitialState(), store.getState());
	}
	const render: FrontendApp['render'] = (client, element, path = '/') =>
		server.renderToStaticMarkup(
			react.createElement(
				tanstack.QueryClientProvider,
				{ client },
				react.createElement(MemoryRouter, { initialEntries: [path] }, element),
			),
		);
	function runHook<T>(client: TestClient, hook: () => T): T {
		const results: T[] = [];
		const Probe = (): null => {
			results.push(hook());
			return null;
		};
		render(client, react.createElement(Probe));
		return results[0] as T;
	}
	return {
		makeClient: () =>
			new tanstack.QueryClient({
				defaultOptions: {
					...defaults,
					queries: { ...defaults.queries, retryOnMount: false },
				},
			}),
		react,
		render,
		runHook,
		setOnline: (isOnline) => tanstack.onlineManager.setOnline(isOnline),
		signInAs: (role) =>
			setStore(useAuthStore, {
				isAuthenticated: true,
				user: { email: 'viewer@example.test', id: 7, role, username: 'viewer' },
			}),
		useWorkspace: (id) => setStore(useWorkspaceStore, { activeWorkspaceId: id }),
	};
}

/**
 * Answer writes the way the server does, and hold every read back until the case is over.
 *
 * @param answer - The body for a write, given what was sent.
 * @returns The bodies the frontend sent, in order.
 */
export function stubWrites(
	answer: (sent: { widgets: object[] }) => unknown,
): { widgets: object[] }[] {
	const sent: { widgets: object[] }[] = [];
	const scope = globalThis as unknown as Record<string, unknown>;
	scope.document = { cookie: '' };
	scope.fetch = (_input: unknown, init?: { body?: string; method?: string }) => {
		if ((init?.method ?? 'GET') === 'GET') return new Promise<Response>(() => undefined);
		const body = JSON.parse(init?.body ?? '{"widgets":[]}') as { widgets: object[] };
		sent.push(body);
		return Promise.resolve(Response.json({ data: answer(body) }));
	};
	return sent;
}

/**
 * Collect what a gate expected and did not get, then end the process with the answer.
 *
 * @param name - The gate's name, as its report should read.
 * @returns `assert` to record an expectation, and `finish` to report and exit.
 */
export function createChecks(name: string): {
	assert: (condition: boolean, message: string) => void;
	finish: () => never;
	/** Assert that rendered text holds every one of `shown` and none of `hidden`. */
	says: (text: string, shown: string[], hidden: string[], message: string) => void;
} {
	const failures: string[] = [];
	let checks = 0;
	const assert = (condition: boolean, message: string): void => {
		checks += 1;
		if (!condition) failures.push(message);
	};
	return {
		assert,
		finish: () => {
			if (failures.length === 0) {
				console.log(`[OK] ${name}: ${String(checks)} checks held`);
				process.exit(0);
			}
			console.error(`[FAIL] ${name}: ${String(failures.length)} of ${String(checks)} failed`);
			for (const failure of failures) console.error(' -', failure);
			process.exit(1);
		},
		says: (text, shown, hidden, message) => {
			const isRight =
				shown.every((part) => text.includes(part)) &&
				!hidden.some((part) => text.includes(part));
			assert(isRight, `${message}; it rendered: ${text}`);
		},
	};
}

/**
 * Reduce markup to the text a reader would see, so an assertion can talk about that instead.
 *
 * @param markup - Rendered HTML.
 * @returns The collapsed text content of that markup.
 */
export function visibleText(markup: string): string {
	return markup
		.replace(/<[^>]*>/g, ' ')
		.replaceAll('&#x27;', "'")
		.replace(/\s+/g, ' ')
		.trim();
}
