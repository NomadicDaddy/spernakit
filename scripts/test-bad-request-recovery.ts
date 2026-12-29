#!/usr/bin/env bun
/**
 * Regression coverage for a rejected filter leaving the page it came from usable.
 *
 * The defect this gate was written for: a GET that the API answered 400 was retried three times
 * with exponential backoff and then thrown into the nearest ErrorBoundary, while the global toast
 * stayed deliberately silent on 400. Settings > Users showed it plainly. Opening
 * `/settings/users?role=manager`, with the lowercase spelling a hand-edited or stale link carries,
 * spent about seven seconds rendering skeletons and then replaced the table, the search box, the
 * role filter and the Create User button with a generic message, with nothing anywhere naming the
 * filter that caused it. The only way back was to edit the URL. Two applications in the fleet
 * reported it, one on the users list and one on an asset list, and both described the same thing:
 * a blank panel, no message, no toast, no retry.
 *
 * The property under test is that a refusal the server will repeat is treated as an answer rather
 * than as a fault: not retried, not escalated past the page, and not silent. Everything else keeps
 * the behavior it had, which is the half worth guarding — a 500 is still transient and still
 * unexpected, a 429 is still left to the fetch layer, and 401, 403 and 404 still belong to the code
 * that already handles them.
 *
 * The rules run in process against `queryErrorPolicy.ts`. The messages run through the application's
 * own query client with its toasts recorded: a refused read names the filters only when the address
 * has some, and a change that fails always says so, once. `refusal-cases.ts` holds which refusals show
 * the server's own sentence. `list-failure-cases.ts` holds that a list which couldn't be loaded says so. `signed-in-cases.ts` and `session-cases.ts` add what a signed-in user sees when the session, a count or a list cannot be
 * read, or a setting is still being saved.
 */
import {
	type FailedResponse,
	shouldRetryFailedQuery,
	shouldThrowFailedQuery,
} from '../frontend/src/lib/queryErrorPolicy.ts';
import {
	createChecks,
	loadFromFrontend,
	loadFrontendApp,
	seedBrowserGlobals,
} from './lib/frontend-render.ts';
import { listFailureCases } from './lib/list-failure-cases.ts';
import { refusalCases } from './lib/refusal-cases.ts';
import { sessionCases } from './lib/session-cases.ts';
import { signedInPages } from './lib/signed-in-cases.ts';

const checks = createChecks('bad-request-recovery');
const { assert, finish, says } = checks;

type ApiErrorClass = new (message: string, status: number, code?: string) => Error;

function response(status: number, code?: string): FailedResponse {
	return { code, status };
}

/** The refusal is final, so asking again is only a delay. */
function aRejectedFilterIsNotRetried(): void {
	const badRequest = response(400, 'VALIDATION_FAILED');
	assert(
		!shouldRetryFailedQuery(0, badRequest),
		'a 400 is retried, so a rejected filter still costs the user a backoff wait before failing',
	);
	assert(
		!shouldRetryFailedQuery(2, badRequest),
		'a 400 is retried on a later attempt, so the no-retry rule is not reached from every count',
	);
}

/** The page can render without the rows; the boundary cannot render the page. */
function aRejectedFilterDoesNotBlankThePage(): void {
	assert(
		!shouldThrowFailedQuery(response(400, 'VALIDATION_FAILED')),
		'a 400 is thrown into the ErrorBoundary, which replaces the page that could have recovered',
	);
	assert(
		!shouldThrowFailedQuery(response(400)),
		'a 400 with no error code is still thrown, so the rule reads the code rather than the status',
	);
}

/** Every other status keeps the treatment it had. */
function nothingElseChanged(): void {
	assert(
		shouldRetryFailedQuery(0, response(500, 'SERVER_INTERNAL_ERROR')),
		'a 500 is no longer retried, so a transient server fault fails on the first attempt',
	);
	assert(
		!shouldRetryFailedQuery(3, response(500, 'SERVER_INTERNAL_ERROR')),
		'a 500 retries past the third attempt',
	);
	assert(
		!shouldRetryFailedQuery(0, response(429, 'RATE_API_LIMIT_EXCEEDED')),
		'a 429 is retried here as well as in the fetch layer, which widens the rate-limit window',
	);
	assert(
		!shouldRetryFailedQuery(0, response(404, 'RESOURCE_NOT_FOUND')),
		'a 404 is retried, so a deleted record costs a backoff wait before the page can say so',
	);

	assert(
		shouldThrowFailedQuery(response(500, 'SERVER_INTERNAL_ERROR')),
		'a 500 no longer reaches the ErrorBoundary, so an unexpected fault renders as an empty page',
	);
	assert(
		!shouldThrowFailedQuery(response(401, 'AUTH_TOKEN_EXPIRED')),
		'a 401 reaches the ErrorBoundary instead of the refresh and redirect that handle it',
	);
	assert(
		!shouldThrowFailedQuery(response(403, 'AUTH_PERMISSION_DENIED')),
		'a 403 reaches the ErrorBoundary instead of the page-level permission check',
	);
	assert(
		!shouldThrowFailedQuery(response(404, 'RESOURCE_NOT_FOUND')),
		'a 404 reaches the ErrorBoundary instead of the page own not-found branch',
	);
}

interface Mutation {
	execute: (variables: undefined) => Promise<unknown>;
}

interface AppClient {
	fetchQuery: (options: object) => Promise<unknown>;
	getMutationCache: () => { build: (client: AppClient, options: object) => Mutation };
}

/**
 * What the application says about a failed read and a failed change.
 *
 * @param ApiError - The frontend's API error class.
 */
async function everyFailureSaysSo(ApiError: ApiErrorClass): Promise<void> {
	const { queryClient } = await loadFromFrontend<{ queryClient: AppClient }>(
		'./src/lib/queryClient.ts',
	);
	const { toast } = await loadFromFrontend<{ toast: { error: unknown } }>('sonner');
	let shown: string[] = [];
	toast.error = (message: string) => shown.push(message);
	/** Fail one request and return every message it caused, joined. */
	const messageOf = async (request: () => Promise<unknown>): Promise<string> => {
		shown = [];
		await request().catch(() => undefined);
		await Bun.sleep(5);
		return shown.join(' | ');
	};
	const fail = (error: Error) => () => Promise.reject(error);
	const change = (error: Error, options: object = {}) =>
		messageOf(() =>
			queryClient
				.getMutationCache()
				.build(queryClient, { mutationFn: fail(error), ...options })
				.execute(undefined),
		);
	let reads = 0;
	const read = (search: string, error = new ApiError('Bad', 400), options: object = {}) => {
		window.location.search = search;
		const queryKey = ['refused', (reads += 1)];
		return messageOf(() =>
			queryClient.fetchQuery({ queryFn: fail(error), queryKey, ...options }),
		);
	};

	says(await read('?role=manager'), ['clear the filters'], [], 'a refused filter went unnamed');
	says(await read(''), ['rejected'], ['filter'], 'a page without filters was told to clear them');

	const onPage = { meta: { showsOwnError: true } };
	const doubled = await read('', undefined, onPage);
	assert(doubled === '', `a page that shows its own failure also got: ${doubled}`);
	const ended = await read('', new ApiError('Ended', 401, 'AUTH_TOKEN_EXPIRED'), onPage);
	says(ended, ['session has expired'], [], 'a page that shows its own failure hid the cause');
	const stale = await read('', undefined, { ...onPage, initialData: [], staleTime: 0 });
	says(stale, ['rejected'], [], 'a refused refresh went unsaid while the page kept its old data');

	const refused = ['refused this change', 'nothing was saved', 'Check your changes'];
	says(await change(new ApiError('Bad', 400)), refused, [], 'a refused change said nothing');
	says(await change(new ApiError('Taken', 409)), refused, [], 'a conflict said nothing');
	const known = await change(new ApiError('Gone', 404, 'RESOURCE_NOT_FOUND'));
	says(known, ['was not found'], refused, 'a known code lost its own message');
	const lost = await change(new TypeError('Failed to fetch'));
	says(lost, ["server didn't answer", 'may not have been saved'], [], 'a lost change was silent');
	for (const own of [{ onError: () => undefined }, { meta: { showsOwnError: true } }]) {
		const twice = await change(new ApiError('Bad', 400), own);
		assert(twice === '', `a change that says it itself also got: ${twice}`);
	}
}

/** A refusal for want of access is final too: the page can say so after the first answer. */
async function aRefusedReadIsSentOnce(ApiError: ApiErrorClass): Promise<void> {
	const { queryClient } = await loadFromFrontend<{ queryClient: AppClient }>(
		'./src/lib/queryClient.ts',
	);
	const timesSent = async (error: Error): Promise<number> => {
		let sent = 0;
		const queryFn = () => {
			sent += 1;
			return Promise.reject(error);
		};
		const queryKey = ['sent', error.message];
		await queryClient.fetchQuery({ queryFn, queryKey, retryDelay: 1 }).catch(() => undefined);
		return sent;
	};
	const refused = await timesSent(new ApiError('No access', 403, 'AUTH_PERMISSION_DENIED'));
	assert(refused === 1, `a read refused with 403 is sent ${String(refused)} times, not once`);
	const faulty = await timesSent(new ApiError('Fault', 500, 'SERVER_INTERNAL_ERROR'));
	assert(faulty === 4, `a read that met a 500 is sent ${String(faulty)} times, not four`);
	const lost = await timesSent(new TypeError('Failed to fetch'));
	assert(lost === 4, `a read without an answer is sent ${String(lost)} times, not four`);
}

async function run(): Promise<void> {
	aRejectedFilterIsNotRetried();
	aRejectedFilterDoesNotBlankThePage();
	nothingElseChanged();

	seedBrowserGlobals('/notifications');
	const { ApiError } = await loadFromFrontend<{ ApiError: ApiErrorClass }>(
		'./src/api/apiError.ts',
	);
	await everyFailureSaysSo(ApiError);
	await aRefusedReadIsSentOnce(ApiError);
	await refusalCases(ApiError, checks);
	const app = await loadFrontendApp();
	await signedInPages(app, ApiError, checks);
	await sessionCases(app, ApiError, checks);
	await listFailureCases(app, ApiError, checks);
	finish();
}

run().catch((err: unknown) => {
	console.error('Fatal error in test-bad-request-recovery:', err);
	process.exit(1);
});
