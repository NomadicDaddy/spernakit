/**
 * Teardown for the throwaway application the auth gates stand up (auth-ordering-fixture.ts).
 *
 * It closes the fixture's database, restores the working directory the disposable mode moved away
 * from, and removes the temp root with a bounded retry, answering whether the root is really gone.
 * It lives beside the fixture so that file stays under the 300-line limit.
 */
import { lstatSync, rmSync } from 'node:fs';

import { closeDatabase } from '../../backend/src/db/index.ts';

/** The waits before each removal attempt: about three seconds in all. */
const REMOVAL_WAITS_MS = [0, 100, 300, 900, 1800] as const;

/** Wait for milliseconds without blocking the event loop. */
function delay(ms: number): Promise<void> {
	return new Promise((resolve) => {
		setTimeout(resolve, ms);
	});
}

/**
 * Whether a path is gone, as temp-db-app.ts decides it: only an lstat ENOENT counts. A failed
 * check (EACCES, EPERM) is not absence, so it is reported as unconfirmed with its code.
 *
 * @param path - The path to look for.
 * @returns 'gone', 'left behind', or 'unconfirmed (<code>)'.
 */
function removalState(path: string): string {
	try {
		lstatSync(path);
	} catch (err) {
		const code = (err as NodeJS.ErrnoException).code ?? 'UNKNOWN';
		return code === 'ENOENT' ? 'gone' : `unconfirmed (${code})`;
	}
	return 'left behind';
}

/**
 * Remove the temp root, retrying briefly: Windows can release a just-closed SQLite handle a moment
 * after closeDatabase resolves, and a single rmSync would leave the tree behind.
 *
 * @param tmpDir - The fixture's own temp root.
 * @returns The root's removalState after the last attempt, 'gone' as soon as it is.
 */
async function removeTempRoot(tmpDir: string): Promise<string> {
	let state = 'left behind';
	for (const waitMs of REMOVAL_WAITS_MS) {
		if (waitMs > 0) await delay(waitMs);
		try {
			rmSync(tmpDir, { force: true, recursive: true });
		} catch {
			// Try again after the next wait; a handle may still be closing.
		}
		state = removalState(tmpDir);
		if (state === 'gone') return state;
	}
	return state;
}

/**
 * One teardown path for every outcome: close the database best-effort (a close error never skips
 * what follows), restore the working directory, then remove the temp root with retries.
 *
 * @param priorCwd - The working directory to return to.
 * @param tmpDir - The fixture's own temp root.
 * @param keepRoot - Skip the removal, for the control that proves the leak check.
 * @returns The temp root's removalState, so callers can report exhaustion instead of hiding it.
 */
async function teardown(priorCwd: string, tmpDir: string, keepRoot = false): Promise<string> {
	try {
		await closeDatabase();
	} catch {
		// A close error must not prevent the working-directory restore or the temp removal.
	}
	process.chdir(priorCwd);
	return keepRoot ? removalState(tmpDir) : removeTempRoot(tmpDir);
}

export { removalState, removeTempRoot, teardown };
