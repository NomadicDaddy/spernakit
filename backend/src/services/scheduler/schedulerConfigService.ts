import { eq } from 'drizzle-orm';

import { getDb } from '../../db/index.ts';
import { scheduledTaskConfigs } from '../../db/schema/scheduledTasks.ts';
import { logScheduler } from '../../utils/logger.ts';
import { type AuditActor, log as logAudit } from '../auditService.ts';
import { tasks } from './schedulerRegistry.ts';
import { rescheduleTask } from './schedulerTicks.ts';

interface TaskConfigOverride {
	cronExpression: string;
	enabled: boolean;
}

/**
 * Load all persisted task config overrides from the database.
 *
 * @returns Map keyed by task name
 */
function loadConfigOverrides(): Map<string, TaskConfigOverride> {
	const db = getDb();
	const rows = db.select().from(scheduledTaskConfigs).all();
	const overrides = new Map<string, TaskConfigOverride>();
	for (const row of rows) {
		overrides.set(row.taskName, {
			cronExpression: row.cronExpression,
			enabled: row.enabled,
		});
	}
	return overrides;
}

/**
 * Save a task config override to the database (upsert by task name).
 *
 * @param taskName - Registered task name
 * @param config - Override values to persist
 */
function saveConfigOverride(taskName: string, config: TaskConfigOverride): void {
	const db = getDb();
	const existing = db
		.select({ id: scheduledTaskConfigs.id })
		.from(scheduledTaskConfigs)
		.where(eq(scheduledTaskConfigs.taskName, taskName))
		.get();

	if (existing) {
		db.update(scheduledTaskConfigs)
			.set({
				cronExpression: config.cronExpression,
				enabled: config.enabled,
				updatedAt: new Date(),
			})
			.where(eq(scheduledTaskConfigs.id, existing.id))
			.run();
	} else {
		db.insert(scheduledTaskConfigs)
			.values({
				cronExpression: config.cronExpression,
				enabled: config.enabled,
				taskName,
			})
			.run();
	}
}

/**
 * Change a task's interval, its enabled state, or both. The setting and its audit entry are stored
 * together first; only then do the task list and the timer change. So a change that can't be stored
 * leaves all of them as they were.
 *
 * @param taskName - Registered task name
 * @param updates - The fields to change; the interval has to be a valid one
 * @param actor - Who changes it, for the audit entry
 * @returns The task's config after the change, or null when no such task is registered
 * @throws Error when the change could not be stored
 */
function changeTaskConfig(
	taskName: string,
	updates: Partial<TaskConfigOverride>,
	actor: AuditActor,
): ({ name: string } & TaskConfigOverride) | null {
	const task = tasks.get(taskName);
	if (!task) return null;
	const config = {
		cronExpression: updates.cronExpression ?? task.cronExpression,
		enabled: updates.enabled ?? task.enabled,
	};

	getDb().transaction(() => {
		saveConfigOverride(taskName, config);
		logAudit({
			action: 'TASK_CONFIG_UPDATE',
			details: { ...config, taskName },
			entityType: 'scheduled_task_configs',
			...actor,
		});
	});
	logScheduler('info', 'Saved task config override', { ...config, taskName });

	Object.assign(task, config);
	rescheduleTask(taskName);
	return { ...config, name: taskName };
}

export { changeTaskConfig, loadConfigOverrides };
export type { TaskConfigOverride };
