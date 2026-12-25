#!/usr/bin/env bun
/**
 * Regression test for two faults in what the scheduler does at startup
 * (audit-logic-1798129638-startup-catch-up-treats-interrupted-and-failed-task-runs-as-completed and
 * audit-deployment-1796422737-restarting-before-a-scheduled-backup-is-due-postpones-it-by-a-full-interval).
 *
 * The real initializeScheduler, against a migrated temporary database, with dummy 24-hour tasks whose
 * history is written first. Long timers are recorded instead of armed, and the monotonic clock is
 * moved by hand, so a day passes at once.
 * 1. At startup a task runs once when its last run was interrupted, when its last run failed, or when
 *    it never ran, if it has no success within the interval. The interrupted run is recorded as failed.
 * 2. A task that succeeded 23 hours ago doesn't run at startup, even when a later run failed. It is
 *    armed for about one hour, runs then, and is armed for the full 24 hours after that.
 * 3. A task that ran at startup is armed for the full interval, even when that run failed.
 * 4. A last success dated in the future waits one interval, not longer.
 * 5. A task whose two newest runs were both interrupted doesn't run at startup, so one that ends the
 *    process can't do so at every restart. It waits one interval from the second interruption, and a
 *    later restart doesn't start that wait again.
 * Then the cases of lib/scheduler-lifecycle-cases.ts: the saved request count and the shutdown.
 */
import { resolve } from 'node:path';

import { getDb } from '../backend/src/db/index.ts';
import { scheduledTaskExecutions } from '../backend/src/db/schema/scheduledTasks.ts';
import { initializeMetricsService } from '../backend/src/services/metricsService.ts';
import {
	initializeScheduler,
	INTERRUPTED_ERROR,
	stopScheduler,
} from '../backend/src/services/scheduler/schedulerLifecycle.ts';
import { metricsCollectionTask } from '../backend/src/services/scheduler/schedulerMetricsExecutor.ts';
import { registerTask, tasks } from '../backend/src/services/scheduler/schedulerRegistry.ts';
import {
	registerShutdownTasks,
	requestCountCases,
	saveRequestCount,
	shutdownCases,
} from './lib/scheduler-lifecycle-cases.ts';
import { startTempDatabase } from './lib/temp-db-app.ts';

const HOUR = 3_600_000;
/** Stored times are whole seconds and the test takes a moment, so delays are compared this loosely. */
const SLACK_MS = 60_000;

const failures: string[] = [];
let checks = 0;
function assert(condition: boolean, message: string): void {
	checks += 1;
	if (!condition) failures.push(message);
}

interface Run {
	hoursAgo: number;
	/** 'interrupted' is a run an earlier startup already marked; 'running' is one this startup finds. */
	status: 'completed' | 'failed' | 'interrupted' | 'running';
}

/** Each task's history, oldest first. */
const HISTORIES: Record<string, Run[]> = {
	'failed-lately': [
		{ hoursAgo: 240, status: 'completed' },
		{ hoursAgo: 1, status: 'failed' },
	],
	'fails-again': [{ hoursAgo: 240, status: 'completed' }],
	'future-dated': [{ hoursAgo: -100, status: 'completed' }],
	interrupted: [
		{ hoursAgo: 240, status: 'completed' },
		{ hoursAgo: 1, status: 'running' },
	],
	'interrupted-twice': [
		{ hoursAgo: 240, status: 'completed' },
		{ hoursAgo: 5, status: 'interrupted' },
		{ hoursAgo: 1, status: 'running' },
	],
	'interrupted-twice-earlier': [
		{ hoursAgo: 240, status: 'completed' },
		{ hoursAgo: 5, status: 'interrupted' },
		{ hoursAgo: 4, status: 'interrupted' },
	],
	'never-ran': [],
	'on-time': [{ hoursAgo: 23, status: 'completed' }],
	'on-time-then-failed': [
		{ hoursAgo: 23, status: 'completed' },
		{ hoursAgo: 2, status: 'failed' },
	],
};
const DUE = ['failed-lately', 'fails-again', 'interrupted', 'never-ran'];
const NOT_DUE = [
	'future-dated',
	'interrupted-twice',
	'interrupted-twice-earlier',
	'on-time',
	'on-time-then-failed',
];
/** The wait after startup, in hours, of every task that doesn't wait the full 24. */
const SHORTER_WAITS: Record<string, number> = {
	'interrupted-twice-earlier': 20,
	'on-time': 1,
	'on-time-then-failed': 1,
};

const runs = new Map<string, number>();
const runCount = (name: string): number => runs.get(name) ?? 0;

function registerWithHistory(name: string, history: Run[]): void {
	registerTask({
		cronExpression: '24h',
		enabled: true,
		handler: () => {
			runs.set(name, runCount(name) + 1);
			if (name === 'fails-again') throw new Error('this task always fails');
			return { ok: true };
		},
		name,
	});
	for (const { hoursAgo, status } of history) {
		const at = new Date(Date.now() - hoursAgo * HOUR);
		getDb()
			.insert(scheduledTaskExecutions)
			.values({
				completedAt: status === 'running' ? null : at,
				createdAt: at,
				error: status === 'interrupted' ? INTERRUPTED_ERROR : null,
				startedAt: at,
				status: status === 'interrupted' ? 'failed' : status,
				taskName: name,
			})
			.run();
	}
}

/** The long timers the scheduler asked for, in order, and a clock that jumps ahead. */
interface HeldTimers {
	armed: { callback: () => void; delayMs: number }[];
	jump: (ms: number) => void;
	restore: () => void;
}

function holdLongTimers(): HeldTimers {
	const realSetTimeout = globalThis.setTimeout;
	const realNow = performance.now.bind(performance);
	const armed: HeldTimers['armed'] = [];
	let offset = 0;
	performance.now = () => realNow() + offset;
	globalThis.setTimeout = ((callback: () => void, delayMs = 0) => {
		if (delayMs < SLACK_MS) return realSetTimeout(callback, delayMs);
		armed.push({ callback, delayMs });
		return realSetTimeout(() => undefined, 0);
	}) as typeof setTimeout;
	return {
		armed,
		jump: (ms) => (offset += ms),
		restore: () => {
			globalThis.setTimeout = realSetTimeout;
			performance.now = realNow;
		},
	};
}

const near = (actual: number, expected: number): boolean => Math.abs(actual - expected) <= SLACK_MS;

function startupCases(timers: HeldTimers): void {
	for (const name of DUE) {
		assert(
			runCount(name) === 1,
			`1: ${name} runs once at startup, ran ${String(runCount(name))}`,
		);
	}
	for (const name of NOT_DUE) {
		assert(runCount(name) === 0, `${name} doesn't run at startup`);
	}
	const orphan = getDb()
		.select()
		.from(scheduledTaskExecutions)
		.all()
		.find((row) => row.taskName === 'interrupted' && row.error !== null);
	assert(orphan?.status === 'failed', '1: the interrupted run is recorded as failed');

	const names = Object.keys(HISTORIES);
	assert(
		timers.armed.length === names.length,
		`3: every task is armed once, got ${String(timers.armed.length)}`,
	);
	for (const [index, name] of names.entries()) {
		const expected = (SHORTER_WAITS[name] ?? 24) * HOUR;
		const got = timers.armed[index]?.delayMs ?? -1;
		assert(
			near(got, expected),
			`${name} is armed for ${String(expected / HOUR)} h, got ${(got / HOUR).toFixed(2)} h`,
		);
	}
}

async function nextTickCases(timers: HeldTimers): Promise<void> {
	const first = timers.armed.splice(0)[Object.keys(HISTORIES).indexOf('on-time')];
	timers.jump(HOUR + SLACK_MS);
	first?.callback();
	await Bun.sleep(50);
	assert(runCount('on-time') === 1, '2: the task on time runs when its hour is up');
	const next = timers.armed[0]?.delayMs ?? -1;
	assert(
		timers.armed.length === 1 && near(next, 24 * HOUR),
		`2: it is then armed for the full interval, got ${(next / HOUR).toFixed(2)} h`,
	);
}

const REPO_ROOT = resolve(import.meta.dir, '..');
const database = startTempDatabase(REPO_ROOT, 'spernakit-scheduler-catch-up-');
const timers = holdLongTimers();
try {
	for (const [name, history] of Object.entries(HISTORIES)) registerWithHistory(name, history);
	await initializeScheduler();
	startupCases(timers);
	await nextTickCases(timers);
	stopScheduler();

	tasks.clear();
	timers.armed.splice(0);
	saveRequestCount();
	registerTask({
		cronExpression: '24h',
		enabled: true,
		handler: metricsCollectionTask,
		name: 'metrics-collection',
	});
	registerShutdownTasks();
	initializeMetricsService();
	await initializeScheduler();
	requestCountCases(assert, REPO_ROOT);
	timers.jump(24 * HOUR + SLACK_MS);
	for (const { callback } of timers.armed.splice(0).slice(1)) callback();
	await shutdownCases(assert, () => timers.armed.length);
} catch (err) {
	failures.push(`unexpected: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
} finally {
	stopScheduler();
	timers.restore();
	await database.dispose();
}

if (failures.length > 0) {
	console.error(
		`scheduler catch-up: ${String(failures.length)} failure(s) of ${String(checks)} checks`,
	);
	for (const failure of failures) console.error(`  - ${failure}`);
	process.exit(1);
}
console.log(`scheduler catch-up: all ${String(checks)} checks passed`);
process.exit(0);
