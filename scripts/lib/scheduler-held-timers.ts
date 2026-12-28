/**
 * Timers and a clock for the scheduler's tests: a long timer is recorded instead of armed, and the
 * monotonic clock is moved by hand, so a day passes at once.
 */

/** A wait shorter than this is a real timer. Stored times are whole seconds, so it is also a slack. */
const SLACK_MS = 60_000;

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

export type { HeldTimers };
export { holdLongTimers, SLACK_MS };
