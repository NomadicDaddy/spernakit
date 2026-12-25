import { and, desc, eq } from 'drizzle-orm';

import { getDb } from '../../db/index.ts';
import { scheduledTaskExecutions } from '../../db/schema/scheduledTasks.ts';
import { logScheduler } from '../../utils/logger.ts';
import { loadConfigOverrides } from './schedulerConfigService.ts';
import { executeTask } from './schedulerExecutor.ts';
import { applyConfigOverrides, parseInterval, tasks } from './schedulerRegistry.ts';
import { armAfter, type TimerHandle } from './schedulerTimer.ts';

/** The error recorded on a run that was still going when the process ended. */
const INTERRUPTED_ERROR = 'Orphaned by process crash - marked failed on restart';

const timeouts = new Map<string, TimerHandle>();
/** The runs in progress, by task name; each settles once the run's outcome is recorded. */
const runningTasks = new Map<string, Promise<void>>();
/** Set while the app shuts down: from then on no timer is armed. */
let stopped = false;

/**
 * Run a task and keep track of it until its outcome is recorded.
 *
 * @param name - Task name
 * @param failureMessage - What to log when the run itself could not be recorded
 * @returns A promise that settles with the run and never rejects
 */
function startRun(name: string, failureMessage: string): Promise<void> {
	const run = executeTask(name)
		.then(() => undefined)
		.catch((err: unknown) => {
			logScheduler('error', failureMessage, { error: err, name });
		})
		.finally(() => {
			runningTasks.delete(name);
		});
	runningTasks.set(name, run);
	return run;
}

/**
 * Schedule a single task tick for `delayMs` from now, re-armed for `intervalMs` after each execution
 * to prevent the cumulative drift setInterval causes. armAfter measures the wait on the monotonic
 * clock, so a wall-clock change never moves it, and arms waits longer than setTimeout's ceiling in
 * chunks; `timeouts` holds the current timer, so clearing it cancels the wait.
 *
 * @param name - Task name
 * @param intervalMs - Interval in milliseconds
 * @param delayMs - The first wait, when it is shorter than the interval
 */
function scheduleNextTick(name: string, intervalMs: number, delayMs = intervalMs): void {
	if (stopped) return;
	const onArm = (handle: TimerHandle): void => {
		timeouts.set(name, handle);
	};
	armAfter(
		delayMs,
		() => {
			if (runningTasks.has(name)) {
				logScheduler('warn', 'Skipping overlapping task execution', { name });
				scheduleNextTick(name, intervalMs);
				return;
			}
			void startRun(name, 'Scheduled task execution error').then(() => {
				scheduleNextTick(name, intervalMs);
			});
		},
		onArm,
	);
}

/**
 * Mark any execution records left in 'running' status as failed.
 * This handles the case where the process crashed mid-execution.
 */
function cleanupOrphanedExecutions(): void {
	const db = getDb();
	const orphaned = db
		.select({ id: scheduledTaskExecutions.id, taskName: scheduledTaskExecutions.taskName })
		.from(scheduledTaskExecutions)
		.where(eq(scheduledTaskExecutions.status, 'running'))
		.all();

	if (orphaned.length === 0) return;

	for (const record of orphaned) {
		db.update(scheduledTaskExecutions)
			.set({
				completedAt: new Date(),
				error: INTERRUPTED_ERROR,
				status: 'failed',
			})
			.where(eq(scheduledTaskExecutions.id, record.id))
			.run();
	}

	logScheduler('warn', 'Cleaned up orphaned task executions', {
		count: orphaned.length,
		taskNames: orphaned.map((r) => r.taskName),
	});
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
 * Find the run that a task's next one is timed from. That is its last success: a failed or
 * interrupted run doesn't count, or a backup that a restart killed would look as if it had just
 * finished. The exception is a task whose two newest runs were both interrupted. It may be what ends
 * the process, so the newer one counts, and the task waits instead of running again at every restart.
 *
 * @param name - Task name
 * @returns When that run ended, in epoch milliseconds, or 0 when there is none
 */
function lastRunEndedMs(name: string): number {
	const db = getDb();
	const [newest, previous] = db
		.select({
			completedAt: scheduledTaskExecutions.completedAt,
			error: scheduledTaskExecutions.error,
		})
		.from(scheduledTaskExecutions)
		.where(eq(scheduledTaskExecutions.taskName, name))
		.orderBy(desc(scheduledTaskExecutions.id))
		.limit(2)
		.all();
	if (newest?.error === INTERRUPTED_ERROR && previous?.error === INTERRUPTED_ERROR) {
		return newest.completedAt?.getTime() ?? 0;
	}

	const lastSuccess = db
		.select({ completedAt: scheduledTaskExecutions.completedAt })
		.from(scheduledTaskExecutions)
		.where(
			and(
				eq(scheduledTaskExecutions.taskName, name),
				eq(scheduledTaskExecutions.status, 'completed'),
			),
		)
		.orderBy(desc(scheduledTaskExecutions.completedAt))
		.limit(1)
		.get();
	return lastSuccess?.completedAt?.getTime() ?? 0;
}

/**
 * Work out how long until a task is due.
 *
 * @param name - Task name
 * @param intervalMs - Interval in milliseconds
 * @returns The wait in milliseconds: 0 when the task is overdue, and one interval at most
 */
function msUntilDue(name: string, intervalMs: number): number {
	const elapsed = Date.now() - lastRunEndedMs(name);
	return Math.min(Math.max(intervalMs - elapsed, 0), intervalMs);
}

/**
 * Run every enabled task that came due while the app was down, once each, and wait for them all.
 *
 * @returns The names of the tasks that ran, whether or not they succeeded
 */
async function runMissedTasks(): Promise<Set<string>> {
	const ran = new Set<string>();
	const pending: Promise<void>[] = [];

	for (const [name, task] of tasks) {
		if (!task.enabled) continue;
		const intervalMs = taskIntervalMs(name, task.cronExpression);
		if (intervalMs === null || msUntilDue(name, intervalMs) > 0) continue;

		logScheduler('info', 'Running missed task after restart', { intervalMs, name });
		ran.add(name);
		pending.push(startRun(name, 'Missed task execution error'));
	}

	await Promise.all(pending);
	return ran;
}

/**
 * Initialize the scheduler: clean up orphaned executions, run missed tasks, then arm every enabled
 * task. A task that just ran waits a full interval; any other waits only for what is left of the
 * current one, so a restart doesn't postpone it.
 */
async function initializeScheduler(): Promise<void> {
	stopped = false;
	applyConfigOverrides(loadConfigOverrides());
	cleanupOrphanedExecutions();
	const ran = await runMissedTasks();

	for (const [name, task] of tasks) {
		if (!task.enabled) continue;
		const intervalMs = taskIntervalMs(name, task.cronExpression);
		if (intervalMs === null) continue;

		const delayMs = ran.has(name) ? intervalMs : msUntilDue(name, intervalMs);
		scheduleNextTick(name, intervalMs, delayMs);
		logScheduler('info', 'Started scheduled task', { delayMs, intervalMs, name });
	}
}

/**
 * Stop the scheduler: clear every timer and arm no new one. Runs in progress go on;
 * waitForRunningTasks waits for them.
 */
function stopScheduler(): void {
	stopped = true;
	for (const [name, handle] of timeouts) {
		clearTimeout(handle);
		logScheduler('info', 'Stopped scheduled task', { name });
	}
	timeouts.clear();
}

/**
 * Wait until the runs in progress have recorded their outcome, within a budget.
 *
 * @param budgetMs - The longest wait in milliseconds
 * @returns The names of the tasks still running when the budget ran out
 */
async function waitForRunningTasks(budgetMs: number): Promise<string[]> {
	await Promise.race([Promise.all(runningTasks.values()), Bun.sleep(Math.max(budgetMs, 0))]);
	return [...runningTasks.keys()];
}

/**
 * Reschedule a single task at runtime.
 * Clears any existing timeout and starts a new one if the task is enabled.
 * Called after an admin updates a task's config.
 *
 * @param name - Registered task name
 */
function rescheduleTask(name: string): void {
	// Clear existing timeout
	const existing = timeouts.get(name);
	if (existing) {
		clearTimeout(existing);
		timeouts.delete(name);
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

	scheduleNextTick(name, intervalMs);
	logScheduler('info', 'Rescheduled task', { intervalMs, name });
}

export {
	initializeScheduler,
	INTERRUPTED_ERROR,
	rescheduleTask,
	stopScheduler,
	waitForRunningTasks,
};
