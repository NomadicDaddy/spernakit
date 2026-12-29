import { and, desc, eq } from 'drizzle-orm';

import { getDb } from '../../db/index.ts';
import { scheduledTaskExecutions } from '../../db/schema/scheduledTasks.ts';
import { logScheduler } from '../../utils/logger.ts';
import { loadConfigOverrides } from './schedulerConfigService.ts';
import { runningTasks } from './schedulerExecutor.ts';
import { applyConfigOverrides, tasks } from './schedulerRegistry.ts';
import { allowTicks, startRun, startTicks, stopTicks, taskIntervalMs } from './schedulerTicks.ts';

/** The error recorded on a run that was still going when the process ended. */
const INTERRUPTED_ERROR = 'Orphaned by process crash - marked failed on restart';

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
	allowTicks();
	applyConfigOverrides(loadConfigOverrides());
	cleanupOrphanedExecutions();
	const ran = await runMissedTasks();

	for (const [name, task] of tasks) {
		if (!task.enabled) continue;
		const intervalMs = taskIntervalMs(name, task.cronExpression);
		if (intervalMs === null) continue;

		const delayMs = ran.has(name) ? intervalMs : msUntilDue(name, intervalMs);
		startTicks(name, intervalMs, delayMs);
		logScheduler('info', 'Started scheduled task', { delayMs, intervalMs, name });
	}
}

/**
 * Stop the scheduler: clear every timer and arm no new one. Runs in progress go on;
 * waitForRunningTasks waits for them.
 */
function stopScheduler(): void {
	for (const name of stopTicks()) logScheduler('info', 'Stopped scheduled task', { name });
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

export { initializeScheduler, INTERRUPTED_ERROR, stopScheduler, waitForRunningTasks };
