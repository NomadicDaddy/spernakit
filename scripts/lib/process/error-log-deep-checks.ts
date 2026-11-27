/**
 * Checks for scripts/test-error-log-wiring.ts on what the log scrub hook does below pino's fixed
 * redact paths, split out so the gate stays under the line cap. Not part of the application.
 *
 * The probe (error-log-probe.ts) logs the values these look for; every destination is checked.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { SENSITIVE_KEY } from '../../../backend/src/utils/logSecretRedaction.ts';

type Assert = (condition: boolean, message: string) => void;

/** The escape byte, built rather than typed so this file stays plain ASCII. */
const ESC = String.fromCharCode(27);

/**
 * Secret-named keys below pino's fixed paths, URLs, and values the hook must keep.
 * @param text The destination's contents.
 * @param label The destination's name, for failure messages.
 * @param marker The run's marker.
 * @param assert The gate's assertion function.
 */
function assertDeepValues(text: string, label: string, marker: string, assert: Assert): void {
	const plain = text.replaceAll(new RegExp(`${ESC}\\[[0-9;]*m`, 'g'), '');
	assert(
		!text.includes(`${marker}-DEEP-SECRET`) && !text.includes(`${marker}-ARRAY-SECRET`),
		`${label}: a secret under a password or token key at depth 3 or in an array element reached the destination`,
	);
	assert(
		text.includes(`${marker}-deep`) && text.includes(`${marker}-in-array`),
		`${label}: the labels beside the deep and in-array secrets must still reach the destination`,
	);
	assert(
		!text.includes(`${marker}-ERROR-SECRET`) && !text.includes(`${marker}-ERROR-TOKEN`),
		`${label}: an Error's own clientSecret or apiToken property at depth 3 reached the destination`,
	);
	assert(
		text.includes(`${marker}-error-label`),
		`${label}: the nested Error's own label must still reach the destination`,
	);
	assert(
		text.includes('2026-11-27T00:00:00.000Z') &&
			text.includes('https://example.test/probe-path?view=1'),
		`${label}: a logged Date and URL must arrive as their ISO and href strings, not rebuilt as {}`,
	);
	assert(
		text.includes('https://example.test/hook') &&
			!text.includes(`${marker}-URL-PASS`) &&
			!text.includes(`${marker}-url-user`),
		`${label}: a logged URL must arrive as its href without its username and password`,
	);
	assert(
		!text.includes(`${marker}-WEBHOOK-PATH`) && !text.includes(`${marker}-HOOKPASS`),
		`${label}: a URL registered whole as a secret must be censored before its userinfo is dropped`,
	);
	assert(
		!text.includes(`${marker}-NORM-PATH`) && !text.includes(`${marker}-NORMPASS`),
		`${label}: a URL registered in a spelling its href normalizes must still be censored`,
	);
	assert(
		/refreshCleaned"?:\s?4/.test(plain) && /resetCleaned"?:\s?5/.test(plain),
		`${label}: cleanup counts logged under keys that name no secret must arrive`,
	);
}

/**
 * The token cleanup task's completion line logs counts. Under token-named keys the hook would
 * replace them with the redaction marker, so the keys at the real call site must name no secret.
 * @param root The repository root.
 * @param assert The gate's assertion function.
 */
function assertCleanupLogKeys(root: string, assert: Assert): void {
	const source = readFileSync(
		join(root, 'backend/src/services/scheduler/cleanupAuth.ts'),
		'utf8',
	);
	const call = /logScheduler\('info', 'Token cleanup task completed', \{([^}]*)\}\);/.exec(
		source,
	);
	const keys = [...(call?.[1] ?? '').matchAll(/^\s*([A-Za-z]+)[,:]/gm)].map(
		(match) => match[1] ?? '',
	);
	assert(
		keys.length === 4 && keys.every((key) => !SENSITIVE_KEY.test(key)),
		`cleanupAuth.ts: the token cleanup log line's count keys must name no secret (found ${JSON.stringify(keys)})`,
	);
}

export { assertCleanupLogKeys, assertDeepValues };
