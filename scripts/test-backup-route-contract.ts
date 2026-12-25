#!/usr/bin/env bun
/**
 * Gate: a failed restore reaches the SYSOP as its own message, not as a general server error.
 *
 * Runs the real application against a throwaway temp-file SQLite database. The restore names a
 * backup that isn't there, so it stops before it touches the database.
 *  1. POST /system/backup/restore answers 500 with the standard error envelope: the code
 *     SERVER_RESTORE_FAILED, the restore's own reason as the message, a request id and no `data`.
 *  2. The page says "Restore failed" with that reason. A refusal below 500 also reads as failed. Any
 *     other server error and no answer at all read as "Restore result unknown", with no advice to
 *     simply try again.
 * What the message says about a rollback is covered by test:backup-staging, cases 25 and 26.
 */
import { join, resolve } from 'node:path';
import { exit } from 'node:process';

import { getConfig } from '../backend/src/config/configLoader.ts';
import { generateAndStoreCsrfToken } from '../backend/src/plugins/csrf.ts';
import { ApiError } from '../frontend/src/api/apiError.ts';
import { type App, type Claim, post, startFixture } from './lib/auth-ordering-fixture.ts';
import { seedUserId } from './lib/temp-db-app.ts';

const repoRoot = resolve(import.meta.dir, '..');
/** A path, not a literal import: the script type-check has no alias for what this module imports. */
const PAGE_MODULE = 'frontend/src/pages/settings/backup/restoreError.ts';
const { describeRestoreError } = (await import(resolve(repoRoot, PAGE_MODULE))) as {
	describeRestoreError: (err: unknown) => { text: string; title: string };
};

const REASON = 'Backup file not found';
const failures: string[] = [];
function assert(condition: boolean, message: string): void {
	if (!condition) failures.push(message);
}

function pageWording(): void {
	const failed = describeRestoreError(new ApiError(REASON, 500, 'SERVER_RESTORE_FAILED'));
	assert(failed.title === 'Restore failed', `2: the restore failed, got ${failed.title}`);
	assert(failed.text === REASON, `2: the reason should be shown, got ${failed.text}`);
	const refused = describeRestoreError(new ApiError('Too many requests', 429));
	assert(refused.title === 'Restore failed', `2: a refusal is a failure, got ${refused.title}`);
	const open: [string, unknown][] = [
		['a general server error', new ApiError('Oops', 500, 'SERVER_INTERNAL_ERROR')],
		["a proxy's 502", new ApiError('Oops', 502)],
		['no answer', new DOMException('Aborted', 'AbortError')],
	];
	for (const [name, err] of open) {
		const { text, title } = describeRestoreError(err);
		assert(title === 'Restore result unknown', `2: ${name} leaves it open, got ${title}`);
		assert(
			text.includes('before you try again'),
			`2: ${name} says to check first, got ${text}`,
		);
	}
}

async function failedRestore(app: App, sysop: Claim): Promise<void> {
	const response = await post(
		app,
		'/api/v1/system/backup/restore',
		{ backupPath: 'missing.backup.db' },
		sysop,
		await generateAndStoreCsrfToken(sysop.id),
	);
	// Let the audit plugin's onAfterResponse write land while the database is still open.
	await new Promise((settled) => setTimeout(settled, 0));
	const body = (await response.json()) as Record<string, unknown>;
	const got = JSON.stringify(body);
	assert(
		response.status === 500,
		`1: a failed restore should answer 500, got ${response.status}`,
	);
	assert(
		body.code === 'SERVER_RESTORE_FAILED',
		`1: the code should name the restore, got ${got}`,
	);
	assert(body.message === REASON, `1: the message should be the restore's reason, got ${got}`);
	assert(
		typeof body.requestId === 'string',
		`1: the answer should carry a request id, got ${got}`,
	);
	assert(!('data' in body), `1: a failure should carry no data, got ${got}`);
}

const { app, dispose, tmpDir } = await startFixture(repoRoot, {
	disposable: true,
});
try {
	getConfig().database.backup.location = join(tmpDir, 'backups');
	await failedRestore(app, { id: seedUserId('SYSOP'), role: 'SYSOP' });
} finally {
	await dispose();
}
pageWording();

if (failures.length > 0) {
	console.error(`backup route contract: ${failures.length} failure(s)`);
	for (const failure of failures) console.error(`  - ${failure}`);
	exit(1);
}
console.log('backup route contract: all checks passed');
