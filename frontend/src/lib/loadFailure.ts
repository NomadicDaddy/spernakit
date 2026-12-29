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
 * Whether a list has nothing to show because its request failed. A list that still has rows from
 * before keeps showing them.
 *
 * @param query - The parts of a query's result this depends on
 * @returns What went wrong and how to try again, or nothing when there is no failure to show
 */
function getLoadFailure(query: {
	data: unknown;
	error: Error | null;
	refetch: () => unknown;
}): LoadFailure | undefined {
	const { data, error, refetch } = query;
	if (!error || data !== undefined) return undefined;
	return { error, onRetry: () => void refetch() };
}

export { getLoadFailure, LIST_SAYS_SO, type LoadFailure };
