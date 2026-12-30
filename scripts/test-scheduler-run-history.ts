#!/usr/bin/env bun
/**
 * Regression coverage for the run history of frequent tasks
 * (`.aidd/features/remediation-20261226-task-history-outgrows-its-cleanup`).
 *
 * Every run stores a row and the daily cleanup removes at most 5,000, so tasks that run every second
 * once filled the table with five million. Runs in process on a throwaway SQLite file and proves
 *  1. a task that runs once a minute or more often keeps its newest success only, removes a backlog
 *     in bounded steps, and never touches a pending or running row or another task's rows;
 *  2. its failures stay, up to the newest KEPT_FAILURES;
 *  3. a task that runs less often keeps every run;
 *  4. the daily cleanup removes every finished run older than the retention, also when there are far
 *     more than 5,000, lets the server answer meanwhile, and leaves a run still going;
 *  5. a run counts as completed even when removing the older ones fails.
 */
import assert from 'node:assert/strict';
import { resolve } from 'node:path';

import { getDb } from '../backend/src/db/index.ts';
import { scheduledTaskExecutions } from '../backend/src/db/schema/scheduledTasks.ts';
import { getRawClient } from '../backend/src/services/database-admin/rawClient.ts';
import { executeTask } from '../backend/src/services/scheduler/schedulerExecutor.ts';
import { registerTask } from '../backend/src/services/scheduler/schedulerRegistry.ts';
import {
	KEPT_FAILURES,
	PRUNE_BATCH,
	removeExpiredRuns,
} from '../backend/src/services/scheduler/schedulerRunHistory.ts';
import { startTempDatabase } from './lib/temp-db-app.ts';

type Status = 'completed' | 'failed' | 'pending' | 'running';

function seed(taskName: string, status: Status, count: number, daysOld = 0): void {
	const createdAt = new Date(Date.now() - daysOld * 86_400_000);
	const rows = Array.from({ length: count }, () => ({
		createdAt,
		startedAt: createdAt,
		status,
		taskName,
	}));
	for (let from = 0; from < rows.length; from += 500)
		getDb()
			.insert(scheduledTaskExecutions)
			.values(rows.slice(from, from + 500))
			.run();
}

function ids(taskName: string, status: Status): number[] {
	return getRawClient()
		.query<{ id: number }, [string, string]>(
			'SELECT id FROM scheduled_task_executions WHERE task_name = ? AND status = ? ORDER BY id',
		)
		.all(taskName, status)
		.map((row) => row.id);
}

function register(name: string, cronExpression: string, handler: () => unknown = () => null): void {
	registerTask({
		cronExpression,
		description: 'A task of this test.',
		enabled: true,
		handler,
		name,
		title: name,
	});
}

const database = startTempDatabase(resolve(import.meta.dir, '..'), 'spernakit-run-history-');
try {
	register('every-minute', '1m');
	register('every-two-minutes', '2m');
	register('always-fails', '1s', () => {
		throw new Error('made to fail');
	});

	seed('every-minute', 'completed', PRUNE_BATCH + 5);
	for (const status of ['failed', 'pending', 'running'] as const) seed('every-minute', status, 3);
	seed('every-two-minutes', 'completed', 10);

	await executeTask('every-minute');
	assert.equal(ids('every-minute', 'completed').length, 6, 'One run removes one batch at most');
	await executeTask('every-minute');
	const kept = ids('every-minute', 'completed');
	assert.equal(kept.length, 1, 'Only the newest success stays');
	await executeTask('every-minute');
	assert(ids('every-minute', 'completed')[0]! > kept[0]!, 'The one that stays is the newest');
	for (const status of ['failed', 'pending', 'running'] as const)
		assert.equal(ids('every-minute', status).length, 3, `${status} rows stay`);

	await executeTask('every-two-minutes');
	assert.equal(ids('every-two-minutes', 'completed').length, 11, 'A slower task keeps every run');

	seed('always-fails', 'completed', 1);
	seed('always-fails', 'failed', KEPT_FAILURES + 20);
	const oldest = ids('always-fails', 'failed').slice(0, 21);
	await executeTask('always-fails');
	const failed = ids('always-fails', 'failed');
	assert.equal(failed.length, KEPT_FAILURES, 'Only the newest failures stay');
	assert(!failed.some((id) => oldest.includes(id)), 'The failures removed are the oldest');
	assert.equal(ids('always-fails', 'completed').length, 1, 'A failure removes no success');

	seed('much-history', 'completed', 11_000, 40);
	seed('much-history', 'failed', 500, 40);
	seed('much-history', 'completed', 7, 20);
	for (const status of ['pending', 'running'] as const) seed('much-history', status, 1, 40);
	let turns = 0;
	const others = setInterval(() => (turns += 1), 0);
	assert.equal(await removeExpiredRuns(30), 11_500, 'One cleanup removes all that is too old');
	clearInterval(others);
	assert(turns > 10, `The server gets a turn between batches, got ${String(turns)}`);
	assert.equal(ids('much-history', 'completed').length, 7, 'Runs within the retention stay');
	for (const status of ['pending', 'running'] as const)
		assert.equal(ids('much-history', status).length, 1, `An old ${status} row stays`);
	assert.equal(await removeExpiredRuns(0), 0, 'A retention of 0 keeps everything');

	getRawClient().exec(
		`CREATE TRIGGER refuse_delete BEFORE DELETE ON scheduled_task_executions
		BEGIN SELECT RAISE(ABORT, 'made to fail'); END`,
	);
	const result = await executeTask('every-minute');
	assert.equal(result.status, 'completed', 'A failed removal does not fail the run');
	assert.equal(ids('every-minute', 'completed').length, 2, 'Nothing was removed');
	console.log('test:scheduler-run-history passed');
} finally {
	await database.dispose();
}
