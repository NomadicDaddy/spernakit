/**
 * scheduler-interval-cases.ts
 *
 * Case 5 of `test-scheduler-task-changes.ts`: intervals on the Scheduled Tasks page.
 */
import { parseInterval } from '../../backend/src/services/scheduler/schedulerRegistry.ts';
import {
	intervalInWords,
	intervalLength,
	isEnterableInterval,
	shortInterval,
} from '../../frontend/src/lib/taskInterval.ts';

/** What the server makes of an interval, or null when it refuses it. */
function serverLength(expression: string): null | number {
	try {
		return parseInterval(expression);
	} catch {
		return null;
	}
}

/**
 * The page refuses the same intervals as the server, sorts by the same length, and says each in words.
 *
 * @param assert - Notes a failure without ending the test.
 */
export function intervalCases(assert: (condition: boolean, message: string) => void): void {
	const intervals: [expression: string, words: string, short: string][] = [
		['6h', 'every 6 hours', '6h'],
		['24h', 'every day', '1d'],
		['168h', 'every 7 days', '7d'],
		['60000ms', 'every minute', '1m'],
		['30s', 'every 30 seconds', '30s'],
		['90m', 'every 90 minutes', '90m'],
		['1500ms', 'every 1500 milliseconds', '1500ms'],
		['10000', 'every 10 seconds', '10s'],
	];
	for (const [expression, words, short] of intervals) {
		const said = intervalInWords(expression);
		assert(said === words, `5: ${expression} reads "${said}", not "${words}"`);
		const opened = shortInterval(expression);
		assert(opened === short, `5: the editor opens ${expression} as ${opened}, not ${short}`);
	}
	const refused = ['6x', '', '0h', '-1h', '1.5h', '6 h', '*/5 * * * *', '99999999999999999d'];
	for (const expression of refused) {
		assert(intervalInWords(expression) === expression, `5: "${expression}" stays as it is`);
	}
	for (const expression of [...intervals.map(([each]) => each), ...refused]) {
		const [page, server] = [intervalLength(expression), serverLength(expression)];
		assert(
			page === server,
			`5: "${expression}" is ${String(page)} to the page and ${String(server)} to the server`,
		);
	}
}

/**
 * What the editor takes, `PATCH /tasks/:name` takes too. The API may take more.
 *
 * @param assert - Notes a failure without ending the test.
 * @param send - Sends the interval for a task and answers with the status.
 */
export async function enteredIntervalCases(
	assert: (condition: boolean, message: string) => void,
	send: (cronExpression: string) => Promise<number>,
): Promise<void> {
	const entries: [text: string, byEditor: boolean, byApi: boolean][] = [
		['30m', true, true],
		['2d', true, true],
		[`${'0'.repeat(18)}6h`, true, true],
		[`${'0'.repeat(19)}6h`, false, false],
		['1500ms', false, true],
		['10000', false, false],
		['0h', false, false],
		['6x', false, false],
	];
	for (const [text, byEditor, byApi] of entries) {
		assert(
			isEnterableInterval(text) === byEditor,
			`5: the editor ${byEditor ? 'takes' : 'refuses'} "${text}"`,
		);
		const status = await send(text);
		assert((status === 200) === byApi, `5: the API answers "${text}" with ${String(status)}`);
	}
}
