/**
 * The text of a health alert, for test:alert-cooldown: one plain sentence with the measured value
 * first, never the check's raw JSON, and without the type and status that have columns of their own.
 */
import { alertMessageFor } from '../../backend/src/services/health/healthAlertMessage.ts';
import { openDisk, resetDisk, runDisk, setDisk } from './alert-test-disk.ts';

const GB = 1024 ** 3;
/** What fits on one line of the alert list on a phone. */
const CUT_AT = 24;

/** @param assert - Records a failed expectation */
function alertMessages(assert: (condition: boolean, message: string) => void): void {
	setDisk('degraded');
	runDisk('degraded');
	const stored = openDisk()[0]?.message ?? '';
	assert(
		/^[\d.]+% of the data disk is free \([\d.]+ GB\), less than [\d.]+%$/.test(stored),
		`message: the real disk check gives a sentence, got ${stored}`,
	);
	resetDisk();

	const disk = (freeBytes: number) =>
		alertMessageFor({
			checkType: 'disk',
			details: { freeBytes, totalBytes: 100 * GB },
			status: 'degraded',
		});
	assert(
		disk(8 * GB).slice(0, CUT_AT) !== disk(9 * GB).slice(0, CUT_AT),
		'message: two values differ even when the list cuts the text',
	);

	const nearTheLimit = disk(19.96 * GB);
	assert(
		!nearTheLimit.startsWith('20%'),
		`message: a value just below the limit never reads as the limit, got ${nearTheLimit}`,
	);

	const expected: [string, Record<string, unknown> | undefined, string][] = [
		[
			'filesystem',
			{ directory: '/app/data', error: 'read-only' },
			"Files can't be written to /app/data: read-only",
		],
		['database', { error: 'disk I/O error' }, "The database can't be read: disk I/O error"],
		['queue', { failed: 2, ids: [1, 2], waiting: 5 }, 'failed: 2, waiting: 5'],
		['queue', { failed: 2, message: 'Two jobs failed' }, 'Two jobs failed'],
		['queue', undefined, 'The check gave no details'],
	];
	for (const [checkType, details, text] of expected) {
		const got = alertMessageFor({
			checkType,
			status: 'unhealthy',
			...(details ? { details } : {}),
		});
		assert(got === text, `message: ${checkType} should read "${text}", got "${got}"`);
	}
}

export { alertMessages };
