#!/usr/bin/env bun
/**
 * Regression coverage for audit-data-architecture-1795797277-long-scheduler-intervals-turn-into-
 * near-immediate-runs.
 *
 * setTimeout clamps a delay above 2,147,483,647 ms (about 24.8 days) to about 1 ms, so a task with a
 * longer interval (a 720-hour backup, a "30d" override) ran almost at once and then in a tight loop.
 * schedulerTimer now arms such a wait in chunks against a deadline on the monotonic clock, re-checking
 * the clock on every wake, and parseInterval refuses anything past 2^52 ms. A fake clock and timer
 * queue keep timer time apart from clock time, so a clock that moves back can be modelled. It asserts:
 *  1. A 30-day interval arms one ceiling-sized chunk, then the remainder, and runs exactly once, at
 *     the deadline and never before it.
 *  2. The ceiling itself is a single timer; one millisecond over it is a chunk plus 1 ms.
 *  3. Clearing the current handle during an intermediate chunk means the task never runs.
 *  4. A clock moved back during the final wait, or a timer that fires early, only re-arms the
 *     remainder; the task runs when the clock reaches the deadline (Roger #69810).
 *  5. parseInterval accepts "30d", "720h" and 2^52 ms and refuses 2^52 + 1, 2^53 - 1, values past
 *     2^53 - 1 in both forms, and zero.
 *  6. schedulerLifecycle arms every tick through armAfter and calls setTimeout and Date.now nowhere
 *     for it, so startup overrides and runtime rescheduling take the same monotonic path.
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { parseInterval } from '../backend/src/services/scheduler/schedulerRegistry.ts';
import {
	armAfter,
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

interface Fake {
	/** Let timer time pass, firing due timers; the clock moves with it. */
	advance: (ms: number) => void;
	cancel: (handle: TimerHandle) => void;
	delays: number[];
	deps: TimerDeps;
	/** Fire the next timer now, ahead of its time, as an early timer would. */
	fireEarly: () => void;
	/** Move the clock alone, as a wall-clock change would, without firing anything. */
	jump: (ms: number) => void;
}

/** Timers run on `elapsed`; the clock reads `elapsed + offset`; `cancelled` stands in for clearTimeout. */
function fakeTimers(): Fake {
	let elapsed = 0;
	let offset = 1_000_000;
	let next = 0;
	const queue: { at: number; callback: () => void; id: number }[] = [];
	const cancelled = new Set<number>();
	const delays: number[] = [];
	const deps: TimerDeps = {
		now: () => elapsed + offset,
		set: (callback, delayMs) => {
			next += 1;
			delays.push(delayMs);
			queue.push({ at: elapsed + delayMs, callback, id: next });
			return next as unknown as TimerHandle;
		},
	};
	const take = (): { callback: () => void; id: number } | undefined => {
		queue.sort((a, b) => a.at - b.at);
		return queue.shift();
	};
	const advance = (ms: number): void => {
		const end = elapsed + ms;
		for (;;) {
			queue.sort((a, b) => a.at - b.at);
			const due = queue[0];
			if (!due || due.at > end) break;
			queue.shift();
			elapsed = due.at;
			if (!cancelled.has(due.id)) due.callback();
		}
		elapsed = end;
	};
	const fireEarly = (): void => {
		const due = take();
		if (due && !cancelled.has(due.id)) due.callback();
	};
	return {
		advance,
		cancel: (h) => cancelled.add(h as unknown as number),
		delays,
		deps,
		fireEarly,
		jump: (ms) => (offset += ms),
	};
}

const noop = (): void => {};

// 1. Thirty days.
{
	const t = fakeTimers();
	let runs = 0;
	armAfter(30 * DAY, () => (runs += 1), noop, t.deps);
	assert(
		t.delays[0] === MAX_TIMER_DELAY_MS,
		`30 days arms a ceiling chunk first (got ${String(t.delays[0])})`,
	);
	t.advance(30 * DAY - 1);
	assert(runs === 0, 'a 30-day task has not run one millisecond before its deadline');
	t.advance(1);
	assert(runs === 1, 'a 30-day task runs exactly once at its deadline');
	assert(t.delays[1] === 30 * DAY - MAX_TIMER_DELAY_MS, 'the second timer is the remainder');
	assert(
		t.delays.every((d) => d <= MAX_TIMER_DELAY_MS),
		'no timer exceeds the ceiling',
	);
}
// 2. The ceiling and one over it.
{
	const t = fakeTimers();
	armAfter(MAX_TIMER_DELAY_MS, noop, noop, t.deps);
	assert(
		t.delays.length === 1 && t.delays[0] === MAX_TIMER_DELAY_MS,
		'the ceiling itself is one timer',
	);
	const u = fakeTimers();
	let runs = 0;
	armAfter(MAX_TIMER_DELAY_MS + 1, () => (runs += 1), noop, u.deps);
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
	armAfter(
		60 * DAY,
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
// 4. A clock moved back during the final wait, and an early timer.
{
	const t = fakeTimers();
	let runs = 0;
	armAfter(10_000, () => (runs += 1), noop, t.deps);
	t.advance(5_000);
	t.jump(-3_000);
	t.advance(5_000);
	assert(runs === 0, 'a clock moved back 3 s during the final wait does not run the task early');
	assert(t.delays.at(-1) === 3_000, 'the wake re-arms the 3 s the clock still owes');
	t.advance(3_000);
	assert(runs === 1, 'the task runs once the clock reaches its deadline');
	const u = fakeTimers();
	let early = 0;
	armAfter(10_000, () => (early += 1), noop, u.deps);
	u.fireEarly();
	assert(
		early === 0 && u.delays.length === 2,
		'a timer that fires early only re-arms the remainder',
	);
}
// 5. parseInterval.
assert(parseInterval('30d') === 30 * DAY, 'parseInterval accepts 30d');
assert(parseInterval('720h') === 30 * DAY, 'parseInterval accepts 720h');
assert(parseInterval(`${String(2 ** 52)}ms`) === 2 ** 52, 'parseInterval accepts 2^52 ms');
for (const bad of [
	`${String(2 ** 52 + 1)}ms`,
	'9007199254740991',
	'99999999999999999999ms',
	'9007199254740993',
	'200000000000d',
	'0',
]) {
	let threw = false;
	try {
		parseInterval(bad);
	} catch {
		threw = true;
	}
	assert(threw, `parseInterval refuses ${bad}`);
}
// 6. The lifecycle's one timer path.
const lifecycle = readFileSync(
	join(ROOT, 'backend/src/services/scheduler/schedulerLifecycle.ts'),
	'utf8',
);
const tick = /function scheduleNextTick[\s\S]*?\n\}/.exec(lifecycle)?.[0] ?? '';
assert(/armAfter\(\s*intervalMs,/.test(tick), 'scheduleNextTick arms through armAfter');
assert(!/\bDate\.now\(/.test(tick), 'scheduleNextTick reads no wall clock');
assert(!/\bsetTimeout\(/.test(lifecycle), 'schedulerLifecycle calls setTimeout nowhere itself');

if (failures.length === 0) {
	console.log(`[OK] scheduler-long-interval: ${String(checks)} assertions.`);
	process.exit(0);
}
console.error('[FAIL] scheduler-long-interval:');
for (const failure of failures) console.error(' -', failure);
process.exit(1);
