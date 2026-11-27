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

const realTimers: TimerDeps = {
	now: () => Date.now(),
	set: (callback, delayMs) => setTimeout(callback, delayMs),
};

/**
 * Call `onDue` at `deadlineMs`, never earlier, however far away the deadline is. A wait longer than
 * setTimeout's ceiling is armed in chunks of at most MAX_TIMER_DELAY_MS, and each chunk re-checks the
 * clock against the deadline, so an intermediate wake-up only re-arms. Every handle is passed to
 * `onArm`: the caller keeps the current one, and clearing it ends the chain, because each chunk is
 * armed only by the chunk before it.
 *
 * @param deadlineMs - Epoch milliseconds at which `onDue` may run
 * @param onDue - Called once, at or after the deadline
 * @param onArm - Receives each armed handle, the current chunk's last
 * @param deps - Clock and timer; the real ones unless a test supplies its own
 */
function armUntil(
	deadlineMs: number,
	onDue: () => void,
	onArm: (handle: TimerHandle) => void,
	deps: TimerDeps = realTimers,
): void {
	const remaining = deadlineMs - deps.now();
	if (remaining > MAX_TIMER_DELAY_MS) {
		onArm(deps.set(() => armUntil(deadlineMs, onDue, onArm, deps), MAX_TIMER_DELAY_MS));
		return;
	}
	onArm(deps.set(onDue, Math.max(0, remaining)));
}

export { armUntil, MAX_TIMER_DELAY_MS };
export type { TimerDeps, TimerHandle };
