#!/usr/bin/env bun
/**
 * Regression test for what happens to a scheduled task that is started or changed by hand
 * (audit-data-architecture-1790852983-scheduler-reschedule-and-manual-trigger-bypass-the-overlap-guard
 * and audit-data-architecture-1795846054-a-rejected-scheduler-configuration-update-leaves-the-task-
 * registry-changed).
 *
 * The real API as an administrator, on a migrated temporary database. Long timers are recorded
 * instead of armed.
 * 1. A task that is running can't be started a second time: 409, and only one run is stored. Its
 *    timer skips a tick meanwhile. Shutdown waits for a run started by hand.
 * 2. A task disabled while it runs arms no timer afterward; one whose interval changes while it runs
 *    has exactly one, with the new interval. A timer given to a task that has one replaces it.
 * 3. The audit entries of a start by hand and of a change name who did it.
 * 4. A change whose setting or audit entry can't be stored leaves the stored setting, the task list
 *    and the timer as they were. One that is stored changes all three.
 * 5. The page reads an interval as the server does: it refuses the same ones, sorts by the same
 *    length, and says each in words. The editor takes none that the API refuses
 *    (`.aidd/features/scheduled-tasks-say-what-they-do`).
 * 6. The task list sends the title and the sentence that a task was registered with.
 */
import { resolve } from 'node:path';

import { getDb } from '../backend/src/db/index.ts';
import { auditLogs } from '../backend/src/db/schema/auditLogs.ts';
import {
	scheduledTaskConfigs,
	scheduledTaskExecutions,
} from '../backend/src/db/schema/scheduledTasks.ts';
import { generateAndStoreCsrfToken } from '../backend/src/plugins/csrf.ts';
import { waitForRunningTasks } from '../backend/src/services/scheduler/schedulerLifecycle.ts';
import { getTaskList, registerTask } from '../backend/src/services/scheduler/schedulerRegistry.ts';
import { startTicks, stopTicks } from '../backend/src/services/scheduler/schedulerTicks.ts';
import { type Claim, patch, post, seedUserId, startFixture } from './lib/auth-ordering-fixture.ts';
import { holdLongTimers } from './lib/scheduler-held-timers.ts';
import { enteredIntervalCases, intervalCases } from './lib/scheduler-interval-cases.ts';

const HOUR = 3_600_000;

const failures: string[] = [];
let checks = 0;
function assert(condition: boolean, message: string): void {
	checks += 1;
	if (!condition) failures.push(message);
}

/** A task whose run ends when the test says so. */
function registerHeldTask(name: string): () => void {
	let finish: () => void = () => undefined;
	registerTask({
		cronExpression: '6h',
		description: 'A task of this test.',
		enabled: true,
		handler: () =>
			new Promise<void>((done) => {
				finish = done;
			}),
		name,
		title: name,
	});
	startTicks(name, 6 * HOUR);
	return () => finish();
}

const { app, dispose } = await startFixture(resolve(import.meta.dir, '..'), {
	disposable: true,
	rootPrefix: 'spernakit-task-changes-',
});
const sysop: Claim = { id: seedUserId('SYSOP'), role: 'SYSOP' };
const csrf = await generateAndStoreCsrfToken(sysop.id);
const PATH = '/api/v1/tasks';

const trigger = (name: string): Promise<Response> =>
	post(app, `${PATH}/${name}/trigger`, {}, sysop, csrf);
const change = async (name: string, body: Record<string, unknown>): Promise<number> =>
	(await patch(app, `${PATH}/${name}`, body, sysop, csrf)).status;

const runsOf = (name: string): string[] =>
	getDb()
		.select()
		.from(scheduledTaskExecutions)
		.all()
		.filter((row) => row.taskName === name)
		.map((row) => row.status);

async function until(condition: () => boolean, what: string): Promise<void> {
	for (let i = 0; i < 200 && !condition(); i += 1) await Bun.sleep(5);
	assert(condition(), `timed out waiting until ${what}`);
}

const timers = holdLongTimers();
/** The tasks' timers armed since the last call, as their delays in hours; the app's own are shorter. */
const armedHours = (): string =>
	timers.armed
		.splice(0)
		.filter((timer) => timer.delayMs > 0.9 * HOUR)
		.map((timer) => (timer.delayMs / HOUR).toFixed(1))
		.join();

async function overlapCases(): Promise<void> {
	const finish = registerHeldTask('held-by-hand');
	const tick = timers.armed.splice(0)[0]?.callback;
	const first = trigger('held-by-hand');
	await until(() => runsOf('held-by-hand').length === 1, 'the first run is stored');

	const second = await trigger('held-by-hand');
	const refusal = (await second.json()) as { message?: string };
	assert(second.status === 409, `1: a second start is refused, got ${String(second.status)}`);
	assert(
		refusal.message === 'This task is already running',
		`1: the refusal says why, got ${JSON.stringify(refusal)}`,
	);
	timers.jump(7 * HOUR);
	tick?.();
	await Bun.sleep(5);
	assert(runsOf('held-by-hand').join() === 'running', '1: the timer skips a tick meanwhile');
	assert(armedHours() === '6.0', '1: and waits for the next one');

	const unfinished = await waitForRunningTasks(20);
	assert(unfinished.join() === 'held-by-hand', '1: shutdown sees a run started by hand');
	setTimeout(finish, 20);
	assert((await waitForRunningTasks(1000)).length === 0, '1: and waits for it');
	assert(runsOf('held-by-hand').join() === 'completed', '1: its outcome is stored by then');
	assert((await first).status === 200, '1: the first start answers 200');

	const again = trigger('held-by-hand');
	await until(() => runsOf('held-by-hand').length === 2, 'the task can be started again');
	finish();
	assert((await again).status === 200, '1: once it has ended, it can be started again');
}

async function changeDuringRun(
	name: string,
	update: Record<string, unknown>,
	expected: { afterChange: string; afterRun: string },
): Promise<void> {
	const finish = registerHeldTask(name);
	const tick = timers.armed.splice(0)[0]?.callback;
	timers.jump(7 * HOUR);
	tick?.();
	await until(() => runsOf(name).length === 1, `${name} runs by its timer`);
	const changed = await change(name, update);
	assert(changed === 200, `2: ${name} takes the change, got ${String(changed)}`);
	const afterChange = armedHours();
	assert(afterChange === expected.afterChange, `2: ${name} is armed for "${afterChange}"`);
	finish();
	await until(() => runsOf(name).join() === 'completed', `${name} ends`);
	await Bun.sleep(5);
	const afterRun = armedHours();
	assert(afterRun === expected.afterRun, `2: the old run of ${name} armed "${afterRun}"`);
}

async function replacedTimerCase(): Promise<void> {
	registerTask({
		cronExpression: '1h',
		description: 'A task of this test.',
		enabled: true,
		handler: () => null,
		name: 'armed-twice',
		title: 'Armed twice',
	});
	startTicks('armed-twice', HOUR, 20);
	startTicks('armed-twice', HOUR, 20);
	await until(() => runsOf('armed-twice').length > 0, 'the task armed twice has run');
	await Bun.sleep(60);
	const runs = runsOf('armed-twice').length;
	assert(runs === 1, `2: a second timer replaces the first, got ${String(runs)} runs`);
	armedHours();
}

/** After the cases above: the real requests they made, each with the account that made it. */
function auditCases(): void {
	const entries = getDb().select().from(auditLogs).all();
	for (const action of ['TASK_TRIGGER', 'TASK_CONFIG_UPDATE']) {
		const actors = entries.filter((row) => row.action === action).map((row) => row.userId);
		assert(
			actors.length > 0 && actors.every((id) => id === sysop.id),
			`3: ${action} names who did it, got ${JSON.stringify(actors)}`,
		);
	}
}

const storedConfig = (name: string): string => {
	const row = getDb()
		.select()
		.from(scheduledTaskConfigs)
		.all()
		.find((config) => config.taskName === name);
	return row ? `${row.cronExpression} ${String(row.enabled)}` : 'none';
};
const listedConfig = (name: string): string => {
	const task = getTaskList().find((entry) => entry.name === name);
	return `${String(task?.cronExpression)} ${String(task?.enabled)}`;
};

async function refusedChangeCases(): Promise<void> {
	registerHeldTask('refuses-changes');
	armedHours();
	for (const [what, table, when] of [
		['the setting', 'scheduled_task_configs', ''],
		['the audit entry', 'audit_logs', "WHEN NEW.action = 'TASK_CONFIG_UPDATE'"],
	] as const) {
		getDb().run(
			`CREATE TRIGGER test_failure BEFORE INSERT ON ${table} ${when}
			BEGIN SELECT RAISE(ABORT, 'made to fail'); END`,
		);
		const refused = await change('refuses-changes', { cronExpression: '1h', enabled: false });
		getDb().run('DROP TRIGGER test_failure');
		assert(refused === 500, `4: ${what} fails, got ${String(refused)}`);
		const stored = storedConfig('refuses-changes');
		assert(stored === 'none', `4: ${what} fails: nothing is stored, got ${stored}`);
		const listed = listedConfig('refuses-changes');
		assert(listed === '6h true', `4: ${what} fails: the list stays, got ${listed}`);
		assert(armedHours() === '', `4: ${what} fails: the timer stays`);
	}

	const changed = await change('refuses-changes', { cronExpression: '1h' });
	assert(changed === 200, `4: a good change is taken, got ${String(changed)}`);
	assert(storedConfig('refuses-changes') === '1h true', '4: it is stored');
	assert(listedConfig('refuses-changes') === '1h true', '4: the list shows it');
	assert(armedHours() === '1.0', '4: the timer follows it');
	assert(
		(await change('no-such-task', { enabled: false })) === 404,
		'4: an unknown task is still a 404',
	);
}

function listedTextCase(): void {
	const task = getTaskList().find(({ name }) => name === 'armed-twice');
	assert(task?.title === 'Armed twice', `6: the title is ${String(task?.title)}`);
	assert(
		task?.description === 'A task of this test.',
		`6: the sentence is ${String(task?.description)}`,
	);
}

try {
	intervalCases(assert);
	await overlapCases();
	await changeDuringRun(
		'disabled-while-running',
		{ enabled: false },
		{
			afterChange: '',
			afterRun: '',
		},
	);
	await changeDuringRun(
		'faster-while-running',
		{ cronExpression: '2h' },
		{
			afterChange: '2.0',
			afterRun: '',
		},
	);
	await replacedTimerCase();
	listedTextCase();
	auditCases();
	await refusedChangeCases();
	await enteredIntervalCases(assert, (cronExpression) =>
		change('refuses-changes', { cronExpression }),
	);
} catch (err) {
	failures.push(`unexpected: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
} finally {
	stopTicks();
	timers.restore();
	await dispose();
}

if (failures.length > 0) {
	console.error(
		`scheduler task changes: ${String(failures.length)} failure(s) of ${String(checks)} checks`,
	);
	for (const failure of failures) console.error(`  - ${failure}`);
	process.exit(1);
}
console.log(`scheduler task changes: all ${String(checks)} checks passed`);
process.exit(0);
