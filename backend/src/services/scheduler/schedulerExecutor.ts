import { desc, eq } from 'drizzle-orm';

import { SERVICE_ERRORS } from '../../constants/serviceResults.ts';
import { getDb } from '../../db/index.ts';
import { scheduledTaskExecutions } from '../../db/schema/scheduledTasks.ts';
import { logScheduler } from '../../utils/logger.ts';
import { type AuditActor, log as logAudit } from '../auditService.ts';
import { type TaskDefinition, tasks } from './schedulerRegistry.ts';
import { pruneFrequentRuns } from './schedulerRunHistory.ts';

interface TaskOutcome {
	durationMs: number;
	error: null | string;
	status: string;
}

/** The runs in progress, by task name; each settles once the run's outcome is recorded. */
const runningTasks = new Map<string, Promise<void>>();

/**
 * Create an execution record for a task that is about to run. A failed write is logged and the task
 * runs without a record: the health check has to run when the database can't be written.
 * @param taskName
 * @param startedAt
 * @returns Execution record ID, or null when it could not be stored
 */
function createExecution(taskName: string, startedAt: Date): null | number {
	try {
		return getDb()
			.insert(scheduledTaskExecutions)
			.values({ startedAt, status: 'running', taskName })
			.returning({ id: scheduledTaskExecutions.id })
			.get().id;
	} catch (err) {
		logScheduler('error', 'Could not record the task run; running it anyway', {
			err,
			taskName,
		});
		return null;
	}
}

/**
 * Mark an execution as completed with its result.
 * @param id
 * @param result
 * @param startedAt
 * @returns Duration in milliseconds
 */
function completeExecution(id: null | number, result: unknown, startedAt: Date): number {
	const completedAt = new Date();
	const durationMs = completedAt.getTime() - startedAt.getTime();
	if (id === null) return durationMs;
	getDb()
		.update(scheduledTaskExecutions)
		.set({
			completedAt,
			durationMs,
			result: result as Record<string, unknown>,
			status: 'completed',
		})
		.where(eq(scheduledTaskExecutions.id, id))
		.run();
	return durationMs;
}

/**
 * Mark an execution as failed with error details.
 * @param id
 * @param error
 * @param startedAt
 * @returns Duration in milliseconds
 */
function failExecution(id: null | number, error: string, startedAt: Date): number {
	const completedAt = new Date();
	const durationMs = completedAt.getTime() - startedAt.getTime();
	if (id === null) return durationMs;
	getDb()
		.update(scheduledTaskExecutions)
		.set({ completedAt, durationMs, error, status: 'failed' })
		.where(eq(scheduledTaskExecutions.id, id))
		.run();
	return durationMs;
}

/**
 * Run a task's handler and record how it ended.
 * @param task
 * @returns Execution result with duration, error, and status
 */
async function runAndRecord(task: TaskDefinition): Promise<TaskOutcome> {
	const taskName = task.name;
	const startedAt = new Date();
	const executionId = createExecution(taskName, startedAt);

	try {
		const result = await task.handler();
		const durationMs = completeExecution(executionId, result, startedAt);
		if (executionId !== null) pruneFrequentRuns(task, executionId, 'completed');
		logScheduler('info', 'Task completed', { durationMs, taskName });
		return { durationMs, error: null, status: 'completed' };
	} catch (err) {
		const errorMessage = err instanceof Error ? err.message : 'Unknown error';
		const durationMs = failExecution(executionId, errorMessage, startedAt);
		if (executionId !== null) pruneFrequentRuns(task, executionId, 'failed');
		logScheduler('error', 'Task failed', { error: errorMessage, taskName });
		return { durationMs, error: errorMessage, status: 'failed' };
	}
}

/**
 * Execute a task by name and log result. Every run goes through here, by the timer, at startup or by
 * hand, so a task never runs twice at once and shutdown can wait for all of them.
 * @param taskName
 * @returns Execution result; TASK_ALREADY_RUNNING as its error when a run was in progress
 */
async function executeTask(taskName: string): Promise<TaskOutcome> {
	const task = tasks.get(taskName);
	if (!task) {
		return { durationMs: 0, error: SERVICE_ERRORS.TASK_NOT_FOUND, status: 'failed' };
	}
	if (runningTasks.has(taskName)) {
		return { durationMs: 0, error: SERVICE_ERRORS.TASK_ALREADY_RUNNING, status: 'failed' };
	}

	const { promise, resolve } = Promise.withResolvers<void>();
	runningTasks.set(taskName, promise);
	try {
		return await runAndRecord(task);
	} finally {
		runningTasks.delete(taskName);
		resolve();
	}
}

/**
 * Manually trigger a task by name.
 *
 * @param taskName - Name of task to trigger
 * @param actor - Who started it, for the audit entry
 * @returns Execution result
 */
async function triggerTask(taskName: string, actor: AuditActor): Promise<TaskOutcome> {
	const result = await executeTask(taskName);

	logAudit({
		action: 'TASK_TRIGGER',
		details: {
			durationMs: result.durationMs,
			error: result.error,
			status: result.status,
			taskName,
		},
		entityType: 'scheduled_task_executions',
		...actor,
	});

	return result;
}

/**
 * Get execution history for a specific task.
 *
 * @param taskName - Name of task
 * @param limitCount - Maximum entries to return (default: 20)
 * @returns Array of execution history entries
 */
function getTaskHistory(
	taskName: string,
	limitCount = 20,
): {
	completedAt: null | string;
	createdAt: string;
	durationMs: null | number;
	error: null | string;
	id: number;
	startedAt: string;
	status: string;
	taskName: string;
}[] {
	const db = getDb();

	const rows = db
		.select()
		.from(scheduledTaskExecutions)
		.where(eq(scheduledTaskExecutions.taskName, taskName))
		.orderBy(desc(scheduledTaskExecutions.createdAt))
		.limit(limitCount)
		.all();

	return rows.map((row) => {
		const safe = (d: Date | null | undefined): null | string =>
			d && !Number.isNaN(d.getTime()) ? d.toISOString() : null;
		return {
			completedAt: safe(row.completedAt),
			createdAt: safe(row.createdAt) ?? new Date(0).toISOString(),
			durationMs: row.durationMs,
			error: row.error,
			id: row.id,
			startedAt: safe(row.startedAt) ?? new Date(0).toISOString(),
			status: row.status,
			taskName: row.taskName,
		};
	});
}

export { executeTask, getTaskHistory, runningTasks, triggerTask };
