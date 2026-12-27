#!/usr/bin/env bun
/**
 * Gate: changing your own password never overwrites one changed meanwhile
 * (remediation-20261126-self-service-password-change-overwrites-a-concurrent-change).
 *
 * changeUserPassword reads the account, then awaits checking the current password, the reuse check
 * and hashing. It used to write by id alone, so a password an administrator set in that window was
 * overwritten and never reached the history. Each case starts a real change and edits the row while
 * the change is inside its awaited work; the row is read before the first await, so the edit always
 * lands after it.
 *
 *  1. Control: an undisturbed change writes the new hash, records the old one once, clears the CSRF
 *     and reset tokens, and ends the sessions and the pending email change.
 *  2. The password changes meanwhile: the request is refused with a message of its own, and the
 *     account, its history, sessions and pending email change stay as the other change left them.
 *  3. The account is deleted meanwhile: the same.
 *
 * Run: bun scripts/test-password-change-claim.ts
 */
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { exit } from 'node:process';

import { initializeConfig } from '../backend/src/config/configLoader.ts';
import { SERVICE_ERRORS } from '../backend/src/constants/serviceResults.ts';
import { eq, getDb } from '../backend/src/db/index.ts';
import { emailChangeTokens } from '../backend/src/db/schema/emailChangeTokens.ts';
import { passwordHistory } from '../backend/src/db/schema/passwordHistory.ts';
import { refreshSessions } from '../backend/src/db/schema/refreshSessions.ts';
import { users } from '../backend/src/db/schema/users.ts';
import { changeUserPassword } from '../backend/src/services/authService.ts';
import { startTempDatabase } from './lib/temp-db-app.ts';

const OLD_PASSWORD = 'Original1!fixture';
const NEW_PASSWORD = 'Replaced2!fixture';
// Cost 4 keeps the fixture fast.
const OLD_HASH = await Bun.password.hash(OLD_PASSWORD, { algorithm: 'bcrypt', cost: 4 });
const LATER = new Date(Date.now() + 3_600_000);

const failures: string[] = [];
function assert(condition: boolean, message: string): void {
	if (!condition) failures.push(message);
}

/** Everything a password change touches, as rows, so two moments can be compared whole. */
function snapshot(id: number): {
	emailChanges: (typeof emailChangeTokens.$inferSelect)[];
	history: string[];
	sessions: (typeof refreshSessions.$inferSelect)[];
	user: typeof users.$inferSelect;
} {
	const db = getDb();
	const user = db.select().from(users).where(eq(users.id, id)).get();
	if (!user) throw new Error(`fixture user ${String(id)} vanished`);
	const history = db.select().from(passwordHistory).where(eq(passwordHistory.userId, id)).all();
	return {
		emailChanges: db
			.select()
			.from(emailChangeTokens)
			.where(eq(emailChangeTokens.userId, id))
			.all(),
		history: history.map((entry) => entry.passwordHash),
		sessions: db.select().from(refreshSessions).where(eq(refreshSessions.userId, id)).all(),
		user,
	};
}

/** An account that must change its password, holds both tokens, a session and an email change. */
function seedAccount(name: string): number {
	const db = getDb();
	const { id } = db
		.insert(users)
		.values({
			csrfToken: `csrf-${name}`,
			email: `${name}@fixture.invalid`,
			passwordHash: OLD_HASH,
			requiresPasswordChange: true,
			resetToken: `reset-${name}`,
			resetTokenExpiresAt: LATER,
			role: 'OPERATOR',
			username: name,
		})
		.returning({ id: users.id })
		.get();
	db.insert(refreshSessions)
		.values({ expiresAt: LATER, familyId: name, tokenHash: randomUUID(), userId: id })
		.run();
	db.insert(emailChangeTokens)
		.values({
			expiresAt: LATER,
			newEmail: `${name}-new@fixture.invalid`,
			tokenHash: randomUUID(),
			userId: id,
		})
		.run();
	return id;
}

async function controlCase(): Promise<void> {
	const id = seedAccount('control');
	const result = await changeUserPassword(id, OLD_PASSWORD, NEW_PASSWORD);
	assert(result.success, `1: an undisturbed change must succeed, got ${String(result.error)}`);
	const { emailChanges, history, sessions, user } = snapshot(id);
	assert(
		await Bun.password.verify(NEW_PASSWORD, user.passwordHash),
		'1: must write the new password',
	);
	assert(history.join() === OLD_HASH, '1: must record the old hash exactly once');
	assert(!user.requiresPasswordChange, '1: must lift the required password change');
	assert(user.csrfToken === null && user.resetToken === null, '1: must clear both tokens');
	assert(sessions.length === 0, '1: must end the sessions');
	assert(
		emailChanges.every((change) => change.consumedAt !== null),
		'1: must cancel the pending email change',
	);
}

async function disturbedCase(
	label: string,
	name: string,
	change: Partial<typeof users.$inferInsert>,
): Promise<void> {
	const id = seedAccount(name);
	const pending = changeUserPassword(id, OLD_PASSWORD, NEW_PASSWORD);
	getDb().update(users).set(change).where(eq(users.id, id)).run();
	const before = snapshot(id);
	const result = await pending;
	assert(!result.success, `${label}: the change must be refused`);
	assert(
		result.error !== undefined &&
			result.error !== SERVICE_ERRORS.INVALID_CREDENTIALS &&
			result.error !== SERVICE_ERRORS.USER_NOT_FOUND &&
			result.error.includes('while this request ran'),
		`${label}: the message must say what happened, got ${String(result.error)}`,
	);
	assert(
		JSON.stringify(snapshot(id)) === JSON.stringify(before),
		`${label}: nothing may change, tokens, history, sessions and email change included`,
	);
}

initializeConfig();
const world = startTempDatabase(resolve(import.meta.dir, '..'), 'spernakit-password-claim-');
try {
	await controlCase();
	await disturbedCase('2: password changed meanwhile', 'changed', {
		passwordChangedAt: new Date(0),
		passwordHash: 'set-by-an-administrator',
	});
	await disturbedCase('3: account deleted meanwhile', 'deleted', { isDeleted: true });
} finally {
	await world.dispose();
}

if (failures.length > 0) {
	console.error('[FAIL] password change claim:');
	for (const failure of failures) console.error(`  - ${failure}`);
	exit(1);
}
console.log('[OK] a password change never overwrites one made while it ran.');
