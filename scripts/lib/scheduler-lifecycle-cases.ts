/**
 * What the scheduler does with runs in progress when the app shuts down, and that a metrics run at
 * startup keeps the saved request count (audit-architecture-1796799752-graceful-shutdown-abandons-
 * running-scheduled-tasks and -startup-catch-up-can-reset-the-persisted-request-count). For
 * test-scheduler-catch-up.ts, which starts the scheduler on a throwaway database first.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { getDb } from '../../backend/src/db/index.ts';
import { scheduledTaskExecutions } from '../../backend/src/db/schema/scheduledTasks.ts';
import { settings } from '../../backend/src/db/schema/settings.ts';
import {
	stopScheduler,
	waitForRunningTasks,
} from '../../backend/src/services/scheduler/schedulerLifecycle.ts';
import { registerTask } from '../../backend/src/services/scheduler/schedulerRegistry.ts';
import { rescheduleTask } from '../../backend/src/services/scheduler/schedulerTicks.ts';

type Assert = (condition: boolean, message: string) => void;

const SAVED_COUNT = '4821';
const COUNT_KEY = 'metrics.requestCount';

/** Two tasks that are due at once: one ends when told to, the other never ends. */
let finishQuickTask: () => void = () => undefined;

function registerShutdownTasks(): void {
	const quick = new Promise<void>((done) => {
		finishQuickTask = done;
	});
	for (const [name, work] of [
		['ends-in-time', quick],
		['never-ends', new Promise<void>(() => undefined)],
	] as const) {
		let first = true;
		registerTask({
			cronExpression: '24h',
			description: 'A task of this test.',
			enabled: true,
			// The run at startup ends at once; the one after it is the run shutdown finds.
			handler: () => {
				if (!first) return work;
				first = false;
				return undefined;
			},
			name,
			title: name,
		});
	}
}

function lastStatus(name: string): string | undefined {
	return getDb()
		.select()
		.from(scheduledTaskExecutions)
		.all()
		.filter((row) => row.taskName === name)
		.at(-1)?.status;
}

/**
 * Stop the scheduler while both tasks run. The one that ends within the budget has its outcome
 * stored when the wait returns, the other is named, and neither arms a timer again.
 */
async function shutdownCases(assert: Assert, armedCount: () => number): Promise<void> {
	const armedBefore = armedCount();
	assert(lastStatus('ends-in-time') === 'running', 'shutdown: the quick task is running');
	stopScheduler();
	setTimeout(finishQuickTask, 20);
	const unfinished = await waitForRunningTasks(200);
	assert(
		unfinished.join() === 'never-ends',
		`shutdown: only the endless task is cut off, got "${unfinished.join()}"`,
	);
	assert(
		lastStatus('ends-in-time') === 'completed',
		`shutdown: the quick task's outcome is stored, got ${String(lastStatus('ends-in-time'))}`,
	);
	rescheduleTask('ends-in-time');
	await Bun.sleep(5);
	assert(armedCount() === armedBefore, 'shutdown: no timer is armed after the stop');
}

function saveRequestCount(): void {
	getDb().insert(settings).values({ key: COUNT_KEY, value: SAVED_COUNT }).run();
}

/** The overdue metrics run at startup wrote the count back; it must be the saved one. */
function requestCountCases(assert: Assert, repoRoot: string): void {
	const stored = getDb()
		.select()
		.from(settings)
		.all()
		.find((row) => row.key === COUNT_KEY)?.value;
	assert(stored === SAVED_COUNT, `startup keeps the request count, got ${String(stored)}`);

	const app = readFileSync(join(repoRoot, 'backend/src/app.ts'), 'utf8');
	const order = ['initializeMetricsService();', '.listen({', 'await initializeScheduler();'];
	const places = order.map((call) => app.indexOf(call));
	assert(
		places.every((place, i) => place > (places[i - 1] ?? 0)),
		'app.ts loads the request count before it listens and before it starts the scheduler',
	);
	const shutdown = app.slice(app.indexOf('async function handleShutdown'));
	const steps = [
		'stopScheduler();',
		'app.server.stop()',
		'waitForRunningTasks(',
		'closeDatabase()',
	];
	const stepPlaces = steps.map((call) => shutdown.indexOf(call));
	assert(
		stepPlaces.every((place, i) => place > (stepPlaces[i - 1] ?? 0)),
		'app.ts stops the scheduler first and waits for running tasks before closing the database',
	);
}

export { registerShutdownTasks, requestCountCases, saveRequestCount, shutdownCases };
