#!/usr/bin/env bun
/**
 * Regression coverage for audit-data-architecture-1795797277-long-scheduler-intervals-turn-into-
 * near-immediate-runs.
 *
 * setTimeout clamps a delay above 2,147,483,647 ms (about 24.8 days) to about 1 ms, so a task with a
 * longer interval (a 720-hour backup, a "30d" override) ran almost at once and then in a tight loop.
 * schedulerTimer.armUntil now arms such a wait in chunks against a deadline, and parseInterval refuses
 * values that are not safe integers. With a fake clock and timer queue, this asserts:
 *  1. A 30-day deadline arms one ceiling-sized chunk, then the remainder, and runs exactly once, at
 *     the deadline and never before it.
 *  2. The ceiling itself is a single timer; one millisecond over it is a chunk plus 1 ms.
 *  3. Clearing the current handle during an intermediate chunk means the task never runs.
 *  4. parseInterval accepts "30d" and "720h" and refuses a value past 2^53 - 1 in both forms.
 *  5. schedulerLifecycle arms every tick through armUntil and calls setTimeout nowhere itself, so
 *     startup overrides and runtime rescheduling take the same path.
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { parseInterval } from '../backend/src/services/scheduler/schedulerRegistry.ts';
import {
	armUntil,
	MAX_TIMER_DELAY_MS,
	type TimerDeps,
	type TimerHandle,
} from '../backend/src/services/scheduler/schedulerTimer.ts';

const ROOT = resolve(import.meta.dir, '..');
const DAY = 86_400_000;
const failures: string[] = [];
let checks = 0;
function assert(condition: boolean, message: string): void {
	checks += 1;
	if (!condition) failures.push(message);
}

/** A clock and timer queue the test advances by hand; `cancelled` stands in for clearTimeout. */
function fakeTimers(): {
	advance: (ms: number) => void;
	cancel: (handle: TimerHandle) => void;
	delays: number[];
	deps: TimerDeps;
} {
	let now = 1_000_000;
	let next = 0;
	const queue: { at: number; callback: () => void; id: number }[] = [];
	const cancelled = new Set<number>();
	const delays: number[] = [];
	const deps: TimerDeps = {
		now: () => now,
		set: (callback, delayMs) => {
			next += 1;
			delays.push(delayMs);
			queue.push({ at: now + delayMs, callback, id: next });
			return next as unknown as TimerHandle;
		},
	};
	const advance = (ms: number): void => {
		const end = now + ms;
		for (;;) {
			queue.sort((a, b) => a.at - b.at);
			const due = queue[0];
			if (!due || due.at > end) break;
			queue.shift();
			now = due.at;
			if (!cancelled.has(due.id)) due.callback();
		}
		now = end;
	};
	return { advance, cancel: (h) => cancelled.add(h as unknown as number), delays, deps };
}

// 1. Thirty days.
{
	const t = fakeTimers();
	let runs = 0;
	armUntil(
		t.deps.now() + 30 * DAY,
		() => (runs += 1),
		() => {},
		t.deps,
	);
	assert(
		t.delays[0] === MAX_TIMER_DELAY_MS,
		`30 days arms a ceiling chunk first (got ${String(t.delays[0])})`,
	);
	t.advance(30 * DAY - 1);
	assert(runs === 0, 'a 30-day task has not run one millisecond before its deadline');
	t.advance(1);
	assert(runs === 1, 'a 30-day task runs exactly once at its deadline');
	assert(
		t.delays.length === 2 && t.delays[1] === 30 * DAY - MAX_TIMER_DELAY_MS,
		'the second timer is the remainder',
	);
	assert(
		t.delays.every((d) => d <= MAX_TIMER_DELAY_MS),
		'no timer exceeds the ceiling',
	);
}
// 2. The ceiling and one over it.
{
	const t = fakeTimers();
	armUntil(
		t.deps.now() + MAX_TIMER_DELAY_MS,
		() => {},
		() => {},
		t.deps,
	);
	assert(
		t.delays.length === 1 && t.delays[0] === MAX_TIMER_DELAY_MS,
		'the ceiling itself is one timer',
	);
	const u = fakeTimers();
	let runs = 0;
	armUntil(
		u.deps.now() + MAX_TIMER_DELAY_MS + 1,
		() => (runs += 1),
		() => {},
		u.deps,
	);
	u.advance(MAX_TIMER_DELAY_MS + 1);
	assert(
		runs === 1 && u.delays.join(',') === `${String(MAX_TIMER_DELAY_MS)},1`,
		'one over the ceiling is a chunk then 1 ms',
	);
}
// 3. Cancelled during an intermediate chunk.
{
	const t = fakeTimers();
	let runs = 0;
	let current: TimerHandle | undefined;
	armUntil(
		t.deps.now() + 60 * DAY,
		() => (runs += 1),
		(h) => (current = h),
		t.deps,
	);
	t.advance(MAX_TIMER_DELAY_MS + 1);
	assert(t.delays.length === 2, 'the second chunk is armed before the cancel');
	if (current !== undefined) t.cancel(current);
	t.advance(60 * DAY);
	assert(runs === 0, 'clearing the current handle mid-chain stops the task for good');
	assert(t.delays.length === 2, 'no further chunk is armed after the cancel');
}
// 4. parseInterval.
assert(parseInterval('30d') === 30 * DAY, 'parseInterval accepts 30d');
assert(parseInterval('720h') === 30 * DAY, 'parseInterval accepts 720h');
for (const bad of ['99999999999999999999ms', '9007199254740993', '200000000000d', '0']) {
	let threw = false;
	try {
		parseInterval(bad);
	} catch {
		threw = true;
	}
	assert(threw, `parseInterval refuses ${bad}`);
}
// 5. The lifecycle's one timer path.
const lifecycle = readFileSync(
	join(ROOT, 'backend/src/services/scheduler/schedulerLifecycle.ts'),
	'utf8',
);
assert(
	/armUntil\(\s*Date\.now\(\) \+ intervalMs,/.test(lifecycle),
	'scheduleNextTick arms through armUntil',
);
assert(!/\bsetTimeout\(/.test(lifecycle), 'schedulerLifecycle calls setTimeout nowhere itself');

if (failures.length === 0) {
	console.log(`[OK] scheduler-long-interval: ${String(checks)} assertions.`);
	process.exit(0);
}
console.error('[FAIL] scheduler-long-interval:');
for (const failure of failures) console.error(' -', failure);
process.exit(1);
