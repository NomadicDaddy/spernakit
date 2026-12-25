import { ApiError } from '@/api/apiError';
import { getSafeErrorMessage } from '@/api/errorHandling';

interface RestoreError {
	text: string;
	title: string;
}

/**
 * What the page says about a restore that didn't succeed.
 *
 * The restore failed only when the server says so, or refused the request. No answer, a proxy's 502
 * or any other server error leaves the outcome open, and trying again could then do harm.
 *
 * @param err - What the restore request was rejected with
 * @returns The alert's title and text
 */
function describeRestoreError(err: unknown): RestoreError {
	if (err instanceof ApiError && (err.code === 'SERVER_RESTORE_FAILED' || err.status < 500)) {
		return {
			text: getSafeErrorMessage(err, 'The server refused the restore.'),
			title: 'Restore failed',
		};
	}
	return {
		text: "The server didn't say how the restore ended. It may still be running, or have stopped partway. Check the app's log before you try again.",
		title: 'Restore result unknown',
	};
}

export { describeRestoreError };
export type { RestoreError };
