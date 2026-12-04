/**
 * How check:drift and check:smoke-steps leave from the middle of a check.
 *
 * `skip` (and check:drift's `fail`) have no return value to hand back, so they raise `ExitSignal`
 * rather than calling `exit`. Every path then leaves through the gate's run function, which is what
 * makes both gates importable and fixture-testable at all. A skip carries its reason, which the run
 * function hands to the entry point for the runner's skip report (lib/skip-report.ts).
 */
import { env } from 'node:process';

import type { SkipReportWriter } from '../skip-report.ts';

export class ExitSignal extends Error {
	code: number;
	skipReason: string | undefined;

	constructor(code: number, skipReason?: string) {
		super(`exit ${code}`);
		this.code = code;
		this.skipReason = skipReason;
	}
}

/**
 * Report a precondition skip with a clearly labelled reason. Skips exit 0 by default, but
 * DRIFT_REQUIRED=1 (set for dance runs) turns them into failures, so an unverifiable check cannot
 * silently pass as OK.
 */
export function skip(reason: string): never {
	if (env['DRIFT_REQUIRED'] === '1') {
		console.error(`[FAIL] DRIFT_REQUIRED=1, would have skipped: ${reason}`);
		throw new ExitSignal(1);
	}
	console.log(`[SKIP] ${reason}`);
	throw new ExitSignal(0, reason);
}

/** The code `signal` carries, after telling `onSkip` the reason when it was a skip. */
export function exitCodeOf(signal: ExitSignal, onSkip?: SkipReportWriter): number {
	if (signal.skipReason !== undefined) onSkip?.(signal.skipReason);
	return signal.code;
}
