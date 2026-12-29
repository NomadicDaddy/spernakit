/** What a list needs in order to say that it couldn't be loaded; spread it onto `LoadFailed`. */
interface LoadFailure {
	error: Error;
	onRetry: () => void;
}

/**
 * `meta` for the query of a list that shows its own failure, a refusal for want of access included,
 * where its rows would be. Nothing is announced a second time in the corner then.
 */
const LIST_SAYS_SO = { showsOwnError: true, showsOwnRefusal: true };

/**
 * Whether an answer has at least one row, wherever the list in it stands: `{ data: [] }`,
 * `{ backups: [] }` and `{ data: { alerts: [], history: [] } }` have none.
 *
 * @param answer - What a list's request last brought, if anything
 * @returns True when there is something to show
 */
function holdsRows(answer: unknown): boolean {
	if (Array.isArray(answer)) return answer.length > 0;
	if (typeof answer !== 'object' || answer === null) return false;
	return Object.values(answer).some(holdsRows);
}

/**
 * Whether a list has nothing to show because its request failed. A list that still has rows from
 * before keeps showing them. One that was empty before says that it failed: whether it still is
 * empty, nobody knows.
 *
 * @param query - The parts of a query's result this depends on. Where an answer holds several
 *   lists, `data` is the one in question
 * @returns What went wrong and how to try again, or nothing when there is no failure to show
 */
function getLoadFailure(query: {
	data: unknown;
	error: Error | null;
	refetch: () => unknown;
}): LoadFailure | undefined {
	const { data, error, refetch } = query;
	if (!error || holdsRows(data)) return undefined;
	return { error, onRetry: () => void refetch() };
}

export { getLoadFailure, holdsRows, LIST_SAYS_SO, type LoadFailure };
