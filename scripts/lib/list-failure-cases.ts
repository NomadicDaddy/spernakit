/**
 * list-failure-cases.ts
 *
 * A list that couldn't be loaded says so, for `test-bad-request-recovery.ts`. It used to show its
 * empty text: Settings > Users answered a refusal with "No users yet. Create the first account", and
 * System Health answered one with "Health checks are passing".
 *
 * A page is drawn once to learn which requests it makes, every one of them gets the same answer, and
 * it is drawn again. So no request is named here, and one that a page adds later is covered.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import {
	type createChecks,
	type FrontendApp,
	loadFromFrontend,
	type TestClient,
	visibleText,
} from './frontend-render.ts';
import { PAGES } from './list-failure-pages.ts';
import { type Component, load } from './signed-in-cases.ts';

type ApiErrorClass = new (message: string, status: number, code?: string) => Error;
type Checks = ReturnType<typeof createChecks>;

interface CachedQuery {
	queryKey: unknown[];
	setState: (state: Record<string, unknown>) => void;
}
type CachingClient = { getQueryCache: () => { getAll: () => CachedQuery[] } } & TestClient;

/** An answer without a single row, in every shape these pages read. */
const NOTHING = {
	backups: [],
	data: Object.assign([], {
		alerts: [],
		checks: [],
		columns: [],
		foreignKeys: [],
		history: [],
	}),
	total: 0,
};

/** The form behind this one needs a data router, which a static render has none of. */
const UNANSWERED = 'health-config';

/** Draw a page whose every request got this answer. */
function drawAnswered(
	app: FrontendApp,
	page: unknown,
	answer: Record<string, unknown>,
	path?: string,
): string {
	const client = app.makeClient() as CachingClient;
	// Twice: an answer to the first requests can lead to others.
	for (let round = 0; round < 2; round += 1) {
		app.render(client, page, path);
		for (const query of client.getQueryCache().getAll()) {
			if (query.queryKey[0] === UNANSWERED) continue;
			query.setState({ fetchStatus: 'idle', ...answer });
		}
	}
	return app.render(client, page, path);
}

/** Every page with lists tells a refusal, a failure and an empty list apart. */
async function pagesSaySo(
	app: FrontendApp,
	ApiError: ApiErrorClass,
	{ assert, says }: Checks,
): Promise<void> {
	const { createElement: h } = app.react;
	const failed = (status: number) => ({
		error: new ApiError('Refused', status),
		status: 'error',
	});
	for (const { empty, missing, name, path, props } of PAGES) {
		const page = h(await load<Component>(`pages/${path}`, name), props);
		const refused = drawAnswered(app, page, failed(403));
		const noAccess = missing.map((what) => `You don't have access to ${what}`);
		says(visibleText(refused), noAccess, [...empty, 'Try again'], `${name}, refused`);
		assert(refused.includes('role="alert"'), `${name} doesn't announce its failure`);
		const gone = missing.map((what) => `Couldn't load ${what}`);
		const unanswered = visibleText(drawAnswered(app, page, failed(404)));
		says(unanswered, [...gone, 'Try again'], empty, `${name}, failed`);
		// It was empty, and the refresh failed: whether it still is empty, nobody knows.
		const stale = visibleText(drawAnswered(app, page, { data: NOTHING, ...failed(404) }));
		says(stale, gone, empty, `${name}, empty before a failed refresh`);
		const none = visibleText(drawAnswered(app, page, { data: NOTHING, status: 'success' }));
		says(none, empty, [...noAccess, ...gone], `${name}, really empty`);
	}

	const Users = h(await load<Component>('pages/settings/users/UsersTab.tsx', 'UsersTab'));
	const filtered = visibleText(drawAnswered(app, Users, failed(400), '/?role=manager'));
	says(filtered, ['Clear filters'], ['Try again', 'No matching rows'], 'a refused filter');
	const plain = visibleText(drawAnswered(app, Users, failed(400)));
	says(plain, ['Try again'], ['Clear filters'], 'a refused list without filters');

	const Members = await load<Component>('pages/workspaces/MemberList.tsx', 'MemberList');
	const failure = { error: new ApiError('Refused', 403), onRetry: () => undefined };
	const members = h(Members, { failure, members: [], selectedUserIds: new Set() });
	const shown = visibleText(app.render(app.makeClient(), members));
	says(shown, ["You don't have access to the members"], ['No members yet'], 'refused members');
}

/** Rows from before outlive a failed refresh. */
async function earlierRowsStay({ assert }: Checks): Promise<void> {
	const { getLoadFailure } = await loadFromFrontend<{
		getLoadFailure: (query: Record<string, unknown>) => { error: Error } | undefined;
	}>('./src/lib/loadFailure.ts');
	const query = { error: new Error('Down'), refetch: () => undefined };
	for (const rows of [
		{ data: [1] },
		{ backups: [1] },
		{ data: { alerts: [], history: [1] } },
		[1],
	]) {
		assert(
			getLoadFailure({ ...query, data: rows }) === undefined,
			`a refresh hid the rows of ${JSON.stringify(rows)}`,
		);
	}
	for (const none of [{ data: [], total: 0 }, { backups: [] }, { data: { alerts: [] } }, []]) {
		assert(
			getLoadFailure({ ...query, data: none }) !== undefined,
			`a failed refresh of ${JSON.stringify(none)} still counts as empty`,
		);
	}
	assert(getLoadFailure({ ...query, data: undefined }) !== undefined, 'a failure went unnoticed');
	assert(
		getLoadFailure({ ...query, data: undefined, error: null }) === undefined,
		'a list on its way counts as failed',
	);
}

interface Place {
	enabled?: boolean;
	meta?: Record<string, boolean>;
}

/** A refusal is announced in the corner unless a place that is waiting for the answer shows it. */
async function cornerSpeaksForSilentPlaces(
	ApiError: ApiErrorClass,
	{ assert }: Checks,
): Promise<void> {
	const { QueryObserver } = await loadFromFrontend<{
		QueryObserver: new (
			client: unknown,
			options: object,
		) => { subscribe: (listener: () => void) => () => void };
	}>('@tanstack/react-query');
	const { queryClient } = await loadFromFrontend<{
		queryClient: { invalidateQueries: (filter: object) => Promise<void> };
	}>('./src/lib/queryClient.ts');
	const { LIST_SAYS_SO } = await loadFromFrontend<{ LIST_SAYS_SO: Record<string, boolean> }>(
		'./src/lib/loadFailure.ts',
	);
	const { toast } = await loadFromFrontend<{ toast: { error: unknown } }>('sonner');
	const shown: string[] = [];
	toast.error = (message: string) => shown.push(message);
	const queryFn = () => Promise.reject(new ApiError('Refused', 403, 'AUTH_PERMISSION_DENIED'));
	const watch = (queryKey: string[], places: Place[]) =>
		places.map((place) =>
			new QueryObserver(queryClient, { queryFn, queryKey, ...place }).subscribe(
				() => undefined,
			),
		);

	/** Wait for a notice, up to two seconds on a busy machine; where none may come, a moment. */
	const listen = async (isExpected: boolean): Promise<void> => {
		const end = Date.now() + (isExpected ? 2000 : 50);
		while (shown.length === 0 && Date.now() < end) await Bun.sleep(5);
	};

	const silent: Place = {};
	const list: Place = { meta: LIST_SAYS_SO };
	const cases: [name: string, places: Place[], isAnnounced: boolean][] = [
		['a place without a word of its own', [silent], true],
		['a list beside a silent place', [silent, list], false],
		['a list that is switched off', [{ ...list, enabled: false }, silent], true],
	];
	for (const [name, places, isAnnounced] of cases) {
		shown.length = 0;
		const leave = watch(['corner', name], places);
		await listen(isAnnounced);
		assert(shown.length > 0 === isAnnounced, `${name}: the corner says "${shown.join()}"`);
		for (const stop of leave) stop();
	}

	const queryKey = ['corner', 'a page that is gone'];
	const [stay, leave] = watch(queryKey, [silent, list]);
	await listen(false);
	leave?.();
	shown.length = 0;
	await queryClient.invalidateQueries({ queryKey });
	await listen(true);
	assert(shown.length > 0, 'a list whose page is gone still keeps the corner quiet');
	stay?.();
}

const SOURCE = resolve(import.meta.dir, '../../frontend/src');
/** The parts themselves, which show what they are given. */
const PARTS = ['components/shared/data-table/', 'components/shared/LoadFailed.tsx'];
const ALLOW = /load-failure-allow: \S+/;

/**
 * Files that can call a list empty and don't say what happens when it couldn't be loaded.
 *
 * A file that renders a `DataTable` or an `EmptyState` handles a failure (`failure=` or
 * `LoadFailed`), or says in a comment why there is none: `load-failure-allow: <reason>`.
 *
 * @param files - Paths under `frontend/src` with their text.
 * @returns The paths that do neither.
 */
export function listsWithoutFailure(files: [path: string, text: string][]): string[] {
	return files
		.filter(([path, text]) => {
			if (PARTS.some((part) => path.startsWith(part))) return false;
			if (!/<(?:DataTable|EmptyState)\b/.test(text)) return false;
			return !/\bfailure=\{|<LoadFailed\b/.test(text) && !ALLOW.test(text);
		})
		.map(([path]) => path);
}

/** The inventory: a list added later is found, in a derived app too. */
function everyListIsCovered({ assert }: Checks): void {
	const files = readdirSync(SOURCE, { recursive: true })
		.map((path) => String(path).replaceAll('\\', '/'))
		.filter((path) => path.endsWith('.tsx'))
		.map((path): [string, string] => [path, readFileSync(join(SOURCE, path), 'utf8')]);
	assert(files.length > 100, `the scan read only ${String(files.length)} files`);
	for (const path of listsWithoutFailure(files)) {
		assert(
			false,
			`frontend/src/${path} can say that a list is empty, and nothing there says that it ` +
				"couldn't be loaded. Pass `failure` to the DataTable or show LoadFailed, as in " +
				'lib/loadFailure.ts, or name the reason in a comment: load-failure-allow: <reason>',
		);
	}
	const found = listsWithoutFailure([
		['a.tsx', '<DataTable columns={c} />'],
		['b.tsx', '<EmptyState title="None" />'],
		['c.tsx', '<DataTable failure={failure} />'],
		['d.tsx', '<EmptyState /> <LoadFailed />'],
		['e.tsx', '// load-failure-allow: nothing is loaded here\n<EmptyState />'],
		['f.tsx', '// load-failure-allow:\n<EmptyState />'],
		['g.tsx', '<Table />'],
	]);
	assert(found.join() === 'a.tsx,b.tsx,f.tsx', `the scan finds ${found.join()}`);
}

/**
 * Run every case.
 *
 * @param app - The application's renderer and query defaults.
 * @param ApiError - The frontend's API error class.
 * @param checks - The calling gate's checks.
 */
export async function listFailureCases(
	app: FrontendApp,
	ApiError: ApiErrorClass,
	checks: Checks,
): Promise<void> {
	// A static render must not see the stand-in document that an earlier case left.
	delete (globalThis as { document?: object }).document;
	app.signInAs('SYSOP');
	app.useWorkspace(1);
	await pagesSaySo(app, ApiError, checks);
	await earlierRowsStay(checks);
	await cornerSpeaksForSilentPlaces(ApiError, checks);
	everyListIsCovered(checks);
}
