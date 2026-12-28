import { SERVICE_ERRORS } from '../../constants/serviceResults.ts';
import { logScheduler } from '../../utils/logger.ts';
import { executeTask } from './schedulerExecutor.ts';
import { parseInterval, tasks } from './schedulerRegistry.ts';
import { armAfter, type TimerHandle } from './schedulerTimer.ts';

/** A task's timer, re-armed after each run. Its handle is the one to clear to end the wait. */
interface Ticker {
	handle?: TimerHandle;
}

/** Each task's current ticker. One that is no longer in here arms no further tick. */
const tickers = new Map<string, Ticker>();
/** Set while the app shuts down: from then on no timer is armed. */
let stopped = false;

/** Let timers be armed, again after a stop. */
function allowTicks(): void {
	stopped = false;
}

/**
 * Clear every timer and arm no new one. A run in progress goes on.
 *
 * @returns The names of the tasks that had a timer
 */
function stopTicks(): string[] {
	stopped = true;
	const names = [...tickers.keys()];
	for (const { handle } of tickers.values()) clearTimeout(handle);
	tickers.clear();
	return names;
}

/**
 * Run a task, unless a run of it is in progress. That, and a run that could not be recorded, is
 * logged.
 *
 * @param name - Task name
 * @param failureMessage - What to log when the run itself could not be recorded
 */
async function startRun(name: string, failureMessage: string): Promise<void> {
	try {
		const { error } = await executeTask(name);
		if (error === SERVICE_ERRORS.TASK_ALREADY_RUNNING) {
			logScheduler('warn', 'Skipping overlapping task execution', { name });
		}
	} catch (err) {
		logScheduler('error', failureMessage, { error: err, name });
	}
}

/**
 * Wait, run the task, and wait again, for as long as the ticker is the task's current one. While the
 * task runs, it may be rescheduled or disabled, or the app may stop: the next tick is then somebody
 * else's, or nobody's. Each wait starts after the run, which prevents the cumulative drift
 * setInterval causes; armAfter measures it on the monotonic clock, so a wall-clock change never
 * moves it, and arms waits longer than setTimeout's ceiling in chunks.
 *
 * @param name - Task name
 * @param ticker - The timer this wait belongs to
 * @param intervalMs - Interval in milliseconds
 * @param delayMs - This wait in milliseconds
 */
function armTick(name: string, ticker: Ticker, intervalMs: number, delayMs: number): void {
	const tick = async (): Promise<void> => {
		await startRun(name, 'Scheduled task execution error');
		if (tickers.get(name) === ticker) armTick(name, ticker, intervalMs, intervalMs);
	};
	armAfter(
		delayMs,
		() => void tick(),
		(handle) => {
			ticker.handle = handle;
		},
	);
}

/**
 * Give a task its timer, in place of any it had.
 *
 * @param name - Task name
 * @param intervalMs - Interval in milliseconds
 * @param delayMs - The first wait, when it is shorter than the interval
 */
function startTicks(name: string, intervalMs: number, delayMs = intervalMs): void {
	if (stopped) return;
	clearTimeout(tickers.get(name)?.handle);
	const ticker: Ticker = {};
	tickers.set(name, ticker);
	armTick(name, ticker, intervalMs, delayMs);
}

/**
 * Read a task's interval, warning when its expression is invalid.
 *
 * @param name - Task name, for the warning
 * @param cronExpression - The task's interval expression
 * @returns The interval in milliseconds, or null when the expression is invalid
 */
function taskIntervalMs(name: string, cronExpression: string): null | number {
	try {
		return parseInterval(cronExpression);
	} catch (err) {
		logScheduler('warn', 'Invalid cron expression', {
			cronExpression,
			error: err instanceof Error ? err.message : String(err),
			name,
		});
		return null;
	}
}

/**
 * Reschedule a single task at runtime: end its timer, and start a new one if the task is enabled.
 * A run in progress goes on and arms nothing afterward. Called after an admin updates a task's
 * config.
 *
 * @param name - Registered task name
 */
function rescheduleTask(name: string): void {
	const existing = tickers.get(name);
	if (existing) {
		clearTimeout(existing.handle);
		tickers.delete(name);
		logScheduler('info', 'Cleared existing timeout for reschedule', { name });
	}

	const task = tasks.get(name);
	if (!task) return;

	if (!task.enabled) {
		logScheduler('info', 'Task disabled, not rescheduling', { name });
		return;
	}

	const intervalMs = taskIntervalMs(name, task.cronExpression);
	if (intervalMs === null) return;

	startTicks(name, intervalMs);
	logScheduler('info', 'Rescheduled task', { intervalMs, name });
}

export { allowTicks, rescheduleTask, startRun, startTicks, stopTicks, taskIntervalMs };
