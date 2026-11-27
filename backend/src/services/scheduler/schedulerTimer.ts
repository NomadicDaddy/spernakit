/**
 * The longest delay setTimeout honours. A longer one is clamped to about 1 ms by the runtime, so a
 * 30-day interval would run almost at once and then again in a tight loop.
 */
const MAX_TIMER_DELAY_MS = 2_147_483_647;

type TimerHandle = ReturnType<typeof setTimeout>;

interface TimerDeps {
	now: () => number;
	set: (callback: () => void, delayMs: number) => TimerHandle;
}

/**
 * performance.now() is monotonic: a wall-clock change (NTP, DST, a manual set) never moves it, so an
 * interval measures elapsed time rather than whatever the clock says.
 */
const realTimers: TimerDeps = {
	now: () => performance.now(),
	set: (callback, delayMs) => setTimeout(callback, delayMs),
};

/**
 * Call `onDue` once `deps.now()` reaches `deadlineMs`, never before, however far away it is. Every
 * wake, the last one included, re-checks the clock: a wait longer than setTimeout's ceiling is armed
 * in chunks of at most MAX_TIMER_DELAY_MS, and a timer that fires before the deadline (an early
 * timer, or a clock that moved back) only re-arms the remainder. Every handle is passed to `onArm`:
 * the caller keeps the current one, and clearing it ends the chain, because each timer is armed only
 * by the one before it.
 *
 * @param deadlineMs - The `deps.now()` reading at which `onDue` may run
 * @param onDue - Called once, at or after the deadline
 * @param onArm - Receives each armed handle, the current timer's last
 * @param deps - Clock and timer; the real monotonic ones unless a test supplies its own
 */
function armUntil(
	deadlineMs: number,
	onDue: () => void,
	onArm: (handle: TimerHandle) => void,
	deps: TimerDeps = realTimers,
): void {
	const remaining = deadlineMs - deps.now();
	if (remaining <= 0) {
		onDue();
		return;
	}
	const wake = (): void => {
		armUntil(deadlineMs, onDue, onArm, deps);
	};
	onArm(deps.set(wake, Math.min(remaining, MAX_TIMER_DELAY_MS)));
}

/**
 * Call `onDue` once `intervalMs` has elapsed from now, by the monotonic clock unless a test supplies
 * its own.
 *
 * @param intervalMs - Wait in milliseconds; parseInterval keeps it at or below 2^52
 * @param onDue - Called once, when the interval has elapsed
 * @param onArm - Receives each armed handle, the current timer's last
 * @param deps - Clock and timer
 */
function armAfter(
	intervalMs: number,
	onDue: () => void,
	onArm: (handle: TimerHandle) => void,
	deps: TimerDeps = realTimers,
): void {
	armUntil(deps.now() + intervalMs, onDue, onArm, deps);
}

export { armAfter, armUntil, MAX_TIMER_DELAY_MS };
export type { TimerDeps, TimerHandle };
