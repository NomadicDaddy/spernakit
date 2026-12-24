#!/usr/bin/env bun
/**
 * Regression gate: changing an account's password or email cancels the links issued before it
 * (audit-logic-1798129638-pending-email-change-and-password-reset-links-survive-credential-changes).
 *
 * The defect: whoever knew the old password could request an email change, wait for the owner to
 * change the password as the warning email told them to, and still confirm the link and take the
 * account. Password-reset links outlived a password or email change in the same way.
 *
 * Runs the real services against a migrated temp database. Each case issues a link, makes one
 * change, then uses the link and requires it to be refused with the account unchanged:
 *  1. an email-change link, after the owner changes the password, completes a reset, has the
 *     password set or a reset link sent by an administrator, or has the email edited by one;
 *  2. an email-change link, after a newer request, and after that newer one is confirmed;
 *  3. a reset link, after a password change, an administrator's password or email change, and a
 *     confirmed email change;
 *  4. an email-change request whose password is replaced while it is being checked.
 * Positive controls: untouched links of both kinds still work, and an administrator's edit that
 * leaves the email alone cancels nothing.
 *
 * Run: bun scripts/test-credential-change-cancels-links.ts
 */
import { join } from 'node:path';
import { exit } from 'node:process';

import { getConfig, initializeConfig } from '../backend/src/config/configLoader.ts';
// eq comes through the DB surface module: this script resolves dependencies from the root
// manifest, which does not carry drizzle-orm.
import { eq, getDb } from '../backend/src/db/index.ts';
import { users } from '../backend/src/db/schema/users.ts';
import { changeUserPassword } from '../backend/src/services/auth/authCore.ts';
import {
	confirmEmailChange,
	requestEmailChange,
} from '../backend/src/services/auth/authEmailChange.ts';
import {
	requestPasswordReset,
	resetPassword,
} from '../backend/src/services/auth/authPasswordReset.ts';
import { updateUser } from '../backend/src/services/user/userCrud.ts';
import { adminResetUserPassword } from '../backend/src/services/user/userPasswordAdminService.ts';
import { startTempDatabase } from './lib/temp-db-app.ts';
import { applyEphemeralAuthKeys } from './lib/test-auth-keys.ts';

interface Account {
	email: string;
	id: number;
}
type Change = (account: Account) => Promise<void> | void;

const ADMIN_ID = 1;
const OLD_PASSWORD = 'Original1!fixture';
const NEW_PASSWORD = 'Replaced2!fixture';
const LATER_PASSWORD = 'Attacker3!fixture';
// Cost 4 keeps the fixture fast; the hash itself is not what is measured.
const OLD_HASH = await Bun.password.hash(OLD_PASSWORD, { algorithm: 'bcrypt', cost: 4 });

const failures: string[] = [];
let checks = 0;
let seq = 0;

function check(condition: boolean, message: string): void {
	checks += 1;
	if (!condition) failures.push(message);
}

/** A step the case depends on: if it fails, the case proves nothing, so stop. */
function must(condition: boolean, step: string): void {
	if (!condition) throw new Error(`fixture step failed: ${step}`);
}

function seedAccount(): Account {
	seq += 1;
	const email = `owner${String(seq)}@fixture.invalid`;
	const { id } = getDb()
		.insert(users)
		.values({
			email,
			emailVerified: true,
			passwordHash: OLD_HASH,
			role: 'OPERATOR',
			username: `linkfixture${String(seq)}`,
		})
		.returning({ id: users.id })
		.get();
	return { email, id };
}

function readAccount(id: number): typeof users.$inferSelect {
	const row = getDb().select().from(users).where(eq(users.id, id)).get();
	if (!row) throw new Error(`fixture user ${String(id)} vanished`);
	return row;
}

async function requestChange(
	account: Account,
	newEmail: string,
	password = OLD_PASSWORD,
): Promise<string> {
	const result = await requestEmailChange(account.id, password, newEmail);
	if (!result.success) throw new Error(`fixture step failed: request ${newEmail}`);
	return result.token;
}

function requestReset(email: string): string {
	const result = requestPasswordReset(email);
	if (!result) throw new Error(`fixture step failed: request a reset for ${email}`);
	return result.token;
}

async function changeOwnPassword({ id }: Account): Promise<void> {
	must((await changeUserPassword(id, OLD_PASSWORD, NEW_PASSWORD)).success, 'change own password');
}

async function completeReset({ email }: Account): Promise<void> {
	must((await resetPassword(requestReset(email), NEW_PASSWORD)).success, 'complete a reset');
}

async function adminSetsPassword({ id }: Account): Promise<void> {
	const options = { mode: 'set', password: NEW_PASSWORD } as const;
	must((await adminResetUserPassword(ADMIN_ID, id, options)).success, 'admin sets a password');
}

async function adminSendsReset({ id }: Account): Promise<void> {
	const sent = await adminResetUserPassword(ADMIN_ID, id, { mode: 'email' }, () =>
		Promise.resolve({ reason: 'sent', success: true }),
	);
	must(sent.success, 'admin sends a reset link');
}

function adminEditsEmail({ id }: Account): void {
	must(updateUser(id, { email: `edited${String(id)}@fixture.invalid` }) !== null, 'edit email');
}

function adminEditsUsername({ id }: Account): void {
	must(updateUser(id, { username: `renamed${String(id)}` }) !== null, 'edit username');
}

async function confirmOwnEmailChange(account: Account): Promise<void> {
	const token = await requestChange(account, `moved${String(account.id)}@fixture.invalid`);
	must(confirmEmailChange(token).success, 'confirm an email change');
}

async function checkEmailChangeLink(
	label: string,
	change: Change,
	stillWorks = false,
): Promise<void> {
	const account = seedAccount();
	const wanted = `other${String(account.id)}@fixture.invalid`;
	const token = await requestChange(account, wanted);
	await change(account);
	const before = readAccount(account.id).email;
	const { success } = confirmEmailChange(token);
	const after = readAccount(account.id).email;
	check(success === stillWorks, `email-change link, ${label}: accepted=${String(success)}`);
	check(
		after === (stillWorks ? wanted : before),
		`email-change link, ${label}: the account email ended as ${after}`,
	);
}

async function checkResetLink(label: string, change: Change, stillWorks = false): Promise<void> {
	const account = seedAccount();
	const token = requestReset(account.email);
	await change(account);
	const before = readAccount(account.id).passwordHash;
	const { success } = await resetPassword(token, LATER_PASSWORD);
	const replaced = readAccount(account.id).passwordHash !== before;
	check(success === stillWorks, `reset link, ${label}: accepted=${String(success)}`);
	check(
		replaced === stillWorks,
		`reset link, ${label}: the password ${replaced ? 'was replaced' : 'was kept'}`,
	);
}

async function checkNewestRequestOnly(): Promise<void> {
	const account = seedAccount();
	const first = await requestChange(account, `first${String(account.id)}@fixture.invalid`);
	const secondEmail = `second${String(account.id)}@fixture.invalid`;
	const second = await requestChange(account, secondEmail);
	check(!confirmEmailChange(first).success, 'a newer request must cancel the earlier link');
	check(confirmEmailChange(second).success, 'the newest link must work');
	check(!confirmEmailChange(first).success, 'the earlier link must stay cancelled');
	check(
		readAccount(account.id).email === secondEmail,
		'the account must keep the address from the newest link',
	);
}

/** The row is read before the first await, so this write lands while the password is checked. */
async function checkPasswordReplacedDuringRequest(): Promise<void> {
	const account = seedAccount();
	const pending = requestEmailChange(account.id, OLD_PASSWORD, 'late@fixture.invalid');
	getDb()
		.update(users)
		.set({ passwordHash: 'replaced-elsewhere' })
		.where(eq(users.id, account.id))
		.run();
	check(!(await pending).success, 'a request must fail when the password it proved is replaced');
}

initializeConfig();
applyEphemeralAuthKeys(getConfig().security);
const database = startTempDatabase(join(import.meta.dir, '..'), 'spernakit-credential-links-');
try {
	const admin = seedAccount();
	must(admin.id === ADMIN_ID, 'the first account is the administrator');

	await checkEmailChangeLink('untouched', () => {}, true);
	await checkEmailChangeLink('after an unrelated edit', adminEditsUsername, true);
	await checkEmailChangeLink('after a password change', changeOwnPassword);
	await checkEmailChangeLink('after a completed reset', completeReset);
	await checkEmailChangeLink('after an admin sets the password', adminSetsPassword);
	await checkEmailChangeLink('after an admin sends a reset link', adminSendsReset);
	await checkEmailChangeLink('after an admin edits the email', adminEditsEmail);
	await checkNewestRequestOnly();
	await checkPasswordReplacedDuringRequest();

	await checkResetLink('untouched', () => {}, true);
	await checkResetLink('after an unrelated edit', adminEditsUsername, true);
	await checkResetLink('after a password change', changeOwnPassword);
	await checkResetLink('after an admin sets the password', adminSetsPassword);
	await checkResetLink('after an admin edits the email', adminEditsEmail);
	await checkResetLink('after a confirmed email change', confirmOwnEmailChange);
} finally {
	await database.dispose();
}

if (failures.length > 0) {
	console.error('[FAIL] Credential-change link regression:');
	for (const failure of failures) console.error(' -', failure);
	exit(1);
}
console.log(`Credential-change link checks passed (${String(checks)} assertions).`);
