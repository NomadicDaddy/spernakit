/**
 * The interval of a scheduled task, as the server keeps it (`6h`, `60000ms`) and as people read it.
 */

/** From the largest unit down, so that the first one that divides an interval is the one to use. */
const UNITS = [
	{ length: 86_400_000, suffix: 'd', word: 'day' },
	{ length: 3_600_000, suffix: 'h', word: 'hour' },
	{ length: 60_000, suffix: 'm', word: 'minute' },
	{ length: 1000, suffix: 's', word: 'second' },
	{ length: 1, suffix: 'ms', word: 'millisecond' },
] as const;

/** The longest interval the server takes, in milliseconds. */
const LONGEST = 2 ** 52;

/**
 * How long an interval is. The scheduler also reads a bare number, which means milliseconds.
 *
 * @param expression - The interval, such as `6h`.
 * @returns Milliseconds, or null for anything the scheduler would refuse.
 */
function intervalLength(expression: string): null | number {
	const [, digits, suffix = 'ms'] = /^(\d+)(ms|[dhms])?$/.exec(expression) ?? [];
	const unit = UNITS.find((candidate) => candidate.suffix === suffix);
	if (digits === undefined || unit === undefined) return null;
	const length = Number(digits) * unit.length;
	return length > 0 && length <= LONGEST ? length : null;
}

/** The amount in the largest unit that needs no fraction, or null when it is no interval. */
function inLargestUnit(
	expression: string,
): { amount: number; suffix: string; word: string } | null {
	const length = intervalLength(expression);
	if (length === null) return null;
	const unit = UNITS.find((each) => length % each.length === 0);
	if (unit === undefined) return null;
	return { amount: length / unit.length, suffix: unit.suffix, word: unit.word };
}

/** The longest text that `PATCH /tasks/:name` takes for an interval. */
const INTERVAL_MAX_CHARS = 20;

/**
 * Whether the editor takes this interval: in the units its hint names, and never one that the server
 * would refuse. The API takes `ms` as well.
 */
function isEnterableInterval(value: string): boolean {
	return (
		/^\d+[dhms]$/.test(value) &&
		value.length <= INTERVAL_MAX_CHARS &&
		intervalLength(value) !== null
	);
}

/** What the editor opens with: `60000ms` as `1m`. Anything unknown stays as it is. */
function shortInterval(expression: string): string {
	const found = inLargestUnit(expression);
	return found ? `${String(found.amount)}${found.suffix}` : expression;
}

/** "every 6 hours", "every day". Anything unknown stays as it is. */
function intervalInWords(expression: string): string {
	const found = inLargestUnit(expression);
	if (!found) return expression;
	return found.amount === 1
		? `every ${found.word}`
		: `every ${String(found.amount)} ${found.word}s`;
}

export { INTERVAL_MAX_CHARS, intervalInWords, intervalLength, isEnterableInterval, shortInterval };
