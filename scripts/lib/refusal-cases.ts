/**
 * refusal-cases.ts
 *
 * Which refusals show the server's own sentence, and which failed reads add nothing to a page that
 * already says so, for `test-bad-request-recovery.ts`.
 */
import { type createChecks, loadFromFrontend } from './frontend-render.ts';

type ApiErrorClass = new (message: string, status: number, code?: string) => Error;
type Checks = ReturnType<typeof createChecks>;

interface ErrorHandling {
	getSafeErrorMessage: (error: unknown, fallback: string) => string;
	showMutationErrorToast: (error: Error) => void;
	showQueryErrorToast: (error: Error, pageSaysSo: boolean, pageNamesRefusal: boolean) => void;
}

const FALLBACK = 'That did not work.';
const IN_USE = '2 reports use this Connection. Move or delete them first.';
const NAME_TAKEN = 'An API key with this name already exists';

/** The two ways a page says that a change was refused. */
type Ways = Record<string, (error: Error) => Promise<string>>;

/** A taken name and a protected item: the server knows what stands in the way. */
async function reasonsAreShown(
	ways: Ways,
	ApiError: ApiErrorClass,
	{ assert, says }: Checks,
): Promise<void> {
	for (const [way, say] of Object.entries(ways)) {
		const inUse = await say(new ApiError(IN_USE, 409, 'RESOURCE_PROTECTED'));
		assert(inUse === IN_USE, `${way} hides why an item is protected: ${inUse}`);
		const taken = await say(new ApiError(NAME_TAKEN, 409, 'RESOURCE_ALREADY_EXISTS'));
		assert(taken === NAME_TAKEN, `${way} hides which name is taken: ${taken}`);

		for (const empty of ['', '  ', 'Conflict']) {
			const general = await say(new ApiError(empty, 409, 'RESOURCE_ALREADY_EXISTS'));
			says(general, ['already exists'], [], `${way} lost the general text for a taken name`);
			const unsaid = await say(new ApiError(empty, 409, 'RESOURCE_PROTECTED'));
			says(unsaid, ['not'], ['Conflict'], `${way} has no text for a refusal without one`);
		}
	}
}

/** Every other text of the server stays out of sight. */
async function otherTextsStayHidden(
	ways: Ways,
	ApiError: ApiErrorClass,
	{ says }: Checks,
): Promise<void> {
	const internal = 'no such column: users.secret in /srv/app';
	const others: [number, string | undefined][] = [
		[400, 'VALIDATION_FAILED'],
		[404, 'RESOURCE_NOT_FOUND'],
		[409, undefined],
		[409, 'SOMETHING_NEW'],
		[500, 'SERVER_INTERNAL_ERROR'],
	];
	for (const [way, say] of Object.entries(ways)) {
		for (const [status, code] of others) {
			const shown = await say(new ApiError(internal, status, code));
			const which = `${way} shows the server's text for ${String(status)} ${code ?? 'without a code'}`;
			says(shown, [' '], ['column', '/srv'], which);
		}
	}
}

/** A page that says the data is missing needs no second message unless that one names a cause. */
async function oneMessagePerFailedRead(
	readError: (error: Error, pageSaysSo: boolean, pageNamesRefusal?: boolean) => Promise<string>,
	ApiError: ApiErrorClass,
	{ assert, says }: Checks,
): Promise<void> {
	const noCause: [number, string | undefined][] = [
		[404, 'RESOURCE_NOT_FOUND'],
		[500, 'SERVER_INTERNAL_ERROR'],
		[503, undefined],
	];
	for (const [status, code] of noCause) {
		const failure = new ApiError('Failed', status, code);
		const twice = await readError(failure, true);
		assert(
			twice === '',
			`a page that says so itself also got, for ${String(status)}: ${twice}`,
		);
		says(await readError(failure, false), [' '], [], `a ${String(status)} went unsaid`);
	}
	const causes: [number, string, string][] = [
		[401, 'AUTH_TOKEN_EXPIRED', 'session has expired'],
		[403, 'AUTH_PERMISSION_DENIED', 'do not have permission'],
		[429, 'RATE_API_LIMIT_EXCEEDED', 'Too many requests'],
	];
	for (const [status, code, cause] of causes) {
		const shown = await readError(new ApiError('Failed', status, code), true);
		says(shown, [cause], [], `a page that says so itself hid the cause of a ${String(status)}`);
	}

	const refused = await readError(
		new ApiError('Failed', 403, 'AUTH_PERMISSION_DENIED'),
		true,
		true,
	);
	assert(refused === '', `a list that names the missing access also got: ${refused}`);
	for (const code of [undefined, 'VALIDATION_FAILED', 'VALIDATION_INVALID_PAGINATION']) {
		const filter = await readError(new ApiError('Failed', 400, code), true, true);
		assert(filter === '', `a list that offers to clear its filters also got: ${filter}`);
	}
	const first = await readError(
		new ApiError('Failed', 403, 'AUTH_PASSWORD_CHANGE_REQUIRED'),
		true,
		true,
	);
	says(first, ['password'], [], 'a list hid that the password has to be changed first');
	const ended = await readError(new ApiError('Failed', 401, 'AUTH_TOKEN_EXPIRED'), true, true);
	says(ended, ['session has expired'], [], 'a list that shows its failure hid an ended session');
}

/**
 * Run the cases against the application's own message functions, with its toasts recorded.
 *
 * @param ApiError - The frontend's API error class.
 * @param checks - Where the results go.
 */
export async function refusalCases(ApiError: ApiErrorClass, checks: Checks): Promise<void> {
	const handling = await loadFromFrontend<ErrorHandling>('./src/api/errorHandling.ts');
	const { toast } = await loadFromFrontend<{ toast: { error: unknown } }>('sonner');
	/** Every message that one call puts in the corner, joined. */
	const toastsOf = async (call: () => void): Promise<string> => {
		const shown: string[] = [];
		toast.error = (message: string) => shown.push(message);
		call();
		await Bun.sleep(5);
		return shown.join(' | ');
	};
	const ways: Ways = {
		getSafeErrorMessage: (error) =>
			Promise.resolve(handling.getSafeErrorMessage(error, FALLBACK)),
		showMutationErrorToast: (error) =>
			toastsOf(() => {
				handling.showMutationErrorToast(error);
			}),
	};

	await reasonsAreShown(ways, ApiError, checks);
	await otherTextsStayHidden(ways, ApiError, checks);
	await oneMessagePerFailedRead(
		(error, pageSaysSo, pageNamesRefusal = false) =>
			toastsOf(() => {
				handling.showQueryErrorToast(error, pageSaysSo, pageNamesRefusal);
			}),
		ApiError,
		checks,
	);
}
