import { and, asc, desc, eq, inArray, lt, sql } from 'drizzle-orm';

import { MS_PER_MINUTE } from '../../constants/scheduler.ts';
import { getDb } from '../../db/index.ts';
import { scheduledTaskExecutions as runs } from '../../db/schema/scheduledTasks.ts';
import { logScheduler } from '../../utils/logger.ts';
import { cutoffDate, isRetentionDisabled, retentionDisabledResult } from './cleanupUtils.ts';
import { parseInterval } from './schedulerRegistry.ts';

/** The most rows removed in one go, so that a large backlog never holds the server up for long. */
const PRUNE_BATCH = 250;
/** The failures a frequent task keeps, so one that fails every second can't fill the table. */
const KEPT_FAILURES = 1000;

/*
 * The queries below join one column to an empty string, which keeps SQLite from using that column's
 * index. With no table statistics it otherwise reads every task's successes to find those of one
 * task: 360 ms a run on a table of five million rows, against 1 to 5 ms this way.
 */

/**
 * Find a task's oldest successes; it needs only the newest one.
 *
 * @param taskName - The task
 * @param id - The run that just ended; only older ones count
 * @returns The ids of at most PRUNE_BATCH runs, oldest first
 */
function olderSuccesses(taskName: string, id: number): number[] {
	return getDb()
		.select({ id: runs.id })
		.from(runs)
		.where(
			and(
				eq(runs.taskName, taskName),
				sql`${runs.status} || '' = 'completed'`,
				lt(runs.id, id),
			),
		)
		.orderBy(asc(runs.id))
		.limit(PRUNE_BATCH)
		.all()
		.map((run) => run.id);
}

/**
 * Find a task's failures beyond its newest KEPT_FAILURES.
 *
 * @param taskName - The task
 * @returns The ids of at most PRUNE_BATCH runs
 */
function surplusFailures(taskName: string): number[] {
	return getDb()
		.select({ id: runs.id })
		.from(runs)
		.where(and(sql`${runs.taskName} || '' = ${taskName}`, eq(runs.status, 'failed')))
		.orderBy(desc(runs.id))
		.limit(PRUNE_BATCH)
		.offset(KEPT_FAILURES)
		.all()
		.map((run) => run.id);
}

/**
 * Remove what a run of a frequent task makes redundant. A task that runs once a minute or more often
 * keeps only its newest success and its newest failures: it would otherwise write far more rows a
 * day than the daily cleanup removes. Tasks that run less often keep every run for the retention
 * window. An error here is logged and never fails the run.
 *
 * @param task - The task that just ran
 * @param task.cronExpression - Its interval expression
 * @param task.name - Its name
 * @param id - The run that just ended
 * @param status - How it ended, which decides what it makes redundant
 */
function pruneFrequentRuns(
	task: { cronExpression: string; name: string },
	id: number,
	status: 'completed' | 'failed',
): void {
	try {
		if (parseInterval(task.cronExpression) > MS_PER_MINUTE) return;
		const redundant =
			status === 'completed' ? olderSuccesses(task.name, id) : surplusFailures(task.name);
		if (redundant.length === 0) return;
		getDb().delete(runs).where(inArray(runs.id, redundant)).run();
	} catch (err) {
		logScheduler('error', 'Could not remove older runs of a frequent task', {
			err,
			taskName: task.name,
		});
	}
}

/**
 * Remove every finished run older than the retention, however many there are. It goes in batches and
 * lets the server answer between them. A run still going stays: it records its outcome in its row,
 * however old that is.
 *
 * @param retentionDays - The retention in days; 0 keeps everything
 * @returns How many runs were removed
 */
async function removeExpiredRuns(retentionDays: number): Promise<number> {
	if (isRetentionDisabled(retentionDays)) {
		return retentionDisabledResult('health-check-cleanup-executions').cleaned;
	}
	const cutoff = cutoffDate(new Date(), retentionDays);
	let removed = 0;
	for (;;) {
		const expired = getDb()
			.select({ id: runs.id })
			.from(runs)
			.where(
				and(
					lt(runs.createdAt, cutoff),
					sql`${runs.status} || '' in ('completed', 'failed')`,
				),
			)
			.limit(PRUNE_BATCH)
			.all()
			.map((run) => run.id);
		if (expired.length === 0) return removed;
		getDb().delete(runs).where(inArray(runs.id, expired)).run();
		removed += expired.length;
		await Bun.sleep(0);
	}
}

export { KEPT_FAILURES, PRUNE_BATCH, pruneFrequentRuns, removeExpiredRuns };
