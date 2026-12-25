#!/usr/bin/env bun
/**
 * Gate: an account that must change its password is held to that, and only to that
 * (`.aidd/features/seed-password-change-enforcement`).
 *
 * Runs the real application in process against a throwaway database:
 *  1. `GET /health` answers such an account as it answers a visitor. It was refused with 403, and
 *     the password page, which asks it whether the server can be reached, said it could not.
 *  2. Every other path stays refused, `/health/details` included.
 *  3. A password reset by email link lifts the hold at once, and a password set by an administrator
 *     starts it at once. The guard remembers each account's flag for a minute, and neither used to
 *     clear that, so the hold could come or go a minute late.
 */
import { createHash, randomBytes } from 'node:crypto';
import { resolve } from 'node:path';
import { exit } from 'node:process';

import { eq, getDb } from '../backend/src/db/index.ts';
import { users } from '../backend/src/db/schema/users.ts';
import { resetPassword } from '../backend/src/services/authService.ts';
import { adminResetUserPassword } from '../backend/src/services/user/userPasswordAdminService.ts';
import {
	type App,
	type Claim,
	get,
	seedUserId,
	startFixture,
} from './lib/auth-ordering-fixture.ts';

const failures: string[] = [];
function assert(condition: boolean, message: string): void {
	if (!condition) failures.push(message);
}

/** Set the flag in the database only, as a value the guard has yet to read. */
function setFlag(id: number, requiresPasswordChange: boolean): void {
	getDb().update(users).set({ requiresPasswordChange }).where(eq(users.id, id)).run();
}

/** Ask an ordinary route: 'held' when the guard refused the account, 'free' when it was answered. */
async function ask(app: App, claim: Claim): Promise<string> {
	const response = await get(app, '/api/v1/notifications', claim);
	if (response.status === 200) return 'free';
	const { code } = (await response.json()) as { code?: string };
	return code === 'AUTH_PASSWORD_CHANGE_REQUIRED' ? 'held' : `${String(response.status)} ${code}`;
}

async function run(app: App): Promise<void> {
	const held: Claim = { id: seedUserId('ADMIN'), role: 'ADMIN' };
	setFlag(held.id, true);

	const visitor = await get(app, '/api/v1/health');
	const account = await get(app, '/api/v1/health', held);
	assert(
		visitor.status === 200,
		`control: a visitor must get 200, got ${String(visitor.status)}`,
	);
	assert(account.status === 200, `health must answer the account, got ${String(account.status)}`);
	const fields = (body: unknown): string =>
		Object.keys(body as object)
			.sort()
			.join(',');
	const [toVisitor, toAccount] = [fields(await visitor.json()), fields(await account.json())];
	assert(toVisitor === toAccount, `health must answer both alike: ${toVisitor} / ${toAccount}`);

	for (const path of ['/health/details', '/health/ready', '/users', '/notifications']) {
		const response = await get(app, `/api/v1${path}`, held);
		const { code } = (await response.json()) as { code?: string };
		assert(
			response.status === 403 && code === 'AUTH_PASSWORD_CHANGE_REQUIRED',
			`${path} must stay refused, got ${String(response.status)} ${String(code)}`,
		);
	}

	// Each step asks first, so the guard has the old flag in memory when the password changes.
	const reset: Claim = { id: seedUserId('OPERATOR'), role: 'OPERATOR' };
	setFlag(reset.id, true);
	assert((await ask(app, reset)) === 'held', 'control: the account must be held at first');
	const token = randomBytes(32).toString('hex');
	const resetToken = createHash('sha256').update(token).digest('hex');
	const resetTokenExpiresAt = new Date(Date.now() + 60_000);
	getDb()
		.update(users)
		.set({ resetToken, resetTokenExpiresAt })
		.where(eq(users.id, reset.id))
		.run();
	const done = await resetPassword(token, 'Linked1!password-fixture');
	assert(done.success, 'control: the reset must succeed');
	// The reset ended every session of this second, so sign in again in the next one.
	await Bun.sleep(1100);
	const lifted = await ask(app, reset);
	assert(lifted === 'free', `a reset by email link must lift the hold at once, got ${lifted}`);

	const other: Claim = { id: seedUserId('VIEWER'), role: 'VIEWER' };
	assert((await ask(app, other)) === 'free', 'control: the account must not be held yet');
	const set = await adminResetUserPassword(held.id, other.id, {
		mode: 'set',
		password: 'Temporary1!password-fixture',
	});
	assert(set.success, `control: the administrator must succeed: ${JSON.stringify(set)}`);
	const started = await ask(app, other);
	assert(started === 'held', `a password an administrator set must hold at once, got ${started}`);

	const mailed: Claim = { id: seedUserId('MANAGER'), role: 'MANAGER' };
	getDb().update(users).set({ emailVerified: true }).where(eq(users.id, mailed.id)).run();
	assert((await ask(app, mailed)) === 'free', 'control: the account must not be held yet');
	const sent = await adminResetUserPassword(held.id, mailed.id, { mode: 'email' }, () =>
		Promise.resolve({ reason: 'sent', success: true }),
	);
	assert(sent.success, `control: the reset email must be sent: ${JSON.stringify(sent)}`);
	const waiting = await ask(app, mailed);
	assert(
		waiting === 'held',
		`a reset email from an administrator must hold at once, got ${waiting}`,
	);
}

const fixture = await startFixture(resolve(import.meta.dir, '..'), { disposable: true });
try {
	await run(fixture.app);
} finally {
	await fixture.dispose();
}

if (failures.length > 0) {
	console.error(`[FAIL] password-change-guard: ${String(failures.length)} failure(s)`);
	for (const failure of failures) console.error(`  - ${failure}`);
	exit(1);
}
console.log(
	'[OK] password-change-guard: an account that must change its password can read /health and nothing else new, and a reset by link or by an administrator takes effect at once',
);
exit(0);
