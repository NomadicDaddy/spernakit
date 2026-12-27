#!/usr/bin/env bun
/**
 * Gate: an account an administrator creates, or whose address an administrator changes, can become
 * verified
 * (audit-logic-1790885878-admin-created-accounts-and-admin-edited-emails-can-never-become-verified-so-pass).
 *
 * Neither ever got a verification mail. A password reset goes only to a verified address, so those
 * people could never reset their password.
 *
 * Runs the real API on a throwaway database. Only nodemailer's transport is replaced, by one that
 * keeps each message, so the tokens are taken from the mail as its reader would. It asserts:
 *  1. An account created by an ADMIN gets a mail. Before its link is used forgot-password sends
 *     nothing; the link verifies the address, and forgot-password then sends a reset mail.
 *  2. The same for an address changed by an ADMIN, with the mail going to the new address.
 *  3. A resend ends the earlier link. It is refused for an unknown user (404), an equal role (403),
 *     a missing CSRF token (403) and a verified address, right after the verification too (400).
 *  4. A create answers while the mail server is still silent, and succeeds when the mail fails or
 *     isn't configured. A resend then says which it was. No log line holds the address or a token.
 *
 * Run: bun scripts/test-admin-email-verification.ts
 */
import { randomBytes } from 'node:crypto';
import { join, resolve } from 'node:path';
import { exit } from 'node:process';

import { getConfig } from '../backend/src/config/configLoader.ts';
import { eq, getDb } from '../backend/src/db/index.ts';
import { users } from '../backend/src/db/schema/users.ts';
import { generateAndStoreCsrfToken } from '../backend/src/plugins/csrf.ts';
import { updateSmtpConfig } from '../backend/src/services/smtpService.ts';
import { logger } from '../backend/src/utils/logger.ts';
import { type App, type Claim, get, post, put, startFixture } from './lib/auth-ordering-fixture.ts';
import { seedUserId } from './lib/temp-db-app.ts';

const repoRoot = resolve(import.meta.dir, '..');
const PASSWORD = 'Verify-Me-1!';
const failures: string[] = [];
function assert(condition: boolean, message: string): void {
	if (!condition) failures.push(message);
}

interface Mail {
	text: string;
	to: string;
}

const mails: Mail[] = [];
const logged: string[] = [];
/** What the stand-in mail server does with a message; replaced by the cases about failures. */
let deliver: (mail: Mail) => Promise<void> = () => Promise.resolve();

// The backend's own copy, which scripts/ can't import by name.
const { default: nodemailer } = (await import(
	Bun.resolveSync('nodemailer', join(repoRoot, 'backend'))
)) as { default: { createTransport: unknown } };
nodemailer.createTransport = () => ({
	sendMail: async (mail: Mail) => {
		await deliver(mail);
		mails.push(mail);
	},
});
for (const level of ['debug', 'info', 'warn', 'error'] as const) {
	logger[level] = (...entry: unknown[]) => {
		logged.push(entry.map((part) => Bun.inspect(part, { depth: 8 })).join(' '));
	};
}

/** Let the mails a request started without waiting for reach the stand-in server. */
async function settle(): Promise<void> {
	await Bun.sleep(50);
}

/** The mails that arrived since the last call. */
async function arrived(): Promise<Mail[]> {
	await settle();
	return mails.splice(0);
}

function tokenOf(mail: Mail | undefined, page: string): string {
	const found = new RegExp(`/${page}\\?token=([^\\s"&]+)`).exec(mail?.text ?? '')?.[1];
	return decodeURIComponent(found ?? '');
}

interface Admin {
	claim: Claim;
	csrf: string;
}

async function create(app: App, admin: Admin, name: string): Promise<number> {
	const body = { email: `${name}@example.com`, password: PASSWORD, username: name };
	const response = await post(app, '/api/v1/users', body, admin.claim, admin.csrf);
	assert(response.status === 201, `creating ${name} must answer 201, got ${response.status}`);
	return getDb().select().from(users).where(eq(users.username, name)).get()?.id ?? 0;
}

function resend(app: App, admin: Admin, id: number, csrf = admin.csrf): Promise<Response> {
	return post(app, `/api/v1/users/${String(id)}/resend-verification`, {}, admin.claim, csrf);
}

async function verify(app: App, token: string): Promise<number> {
	return (await post(app, '/api/v1/auth/verify-email', { token })).status;
}

async function forgot(app: App, email: string): Promise<Mail[]> {
	await post(app, '/api/v1/auth/forgot-password', { email });
	return arrived();
}

/** Whether the Users list calls this account verified. */
async function listedAsVerified(app: App, admin: Admin, id: number): Promise<unknown> {
	const response = await get(app, '/api/v1/users?limit=100', admin.claim);
	const { data } = (await response.json()) as { data: { emailVerified?: boolean; id: number }[] };
	return data.find((user) => user.id === id)?.emailVerified;
}

/** From the verification mail to a reset mail, for one account whose address isn't verified. */
async function mailToReset(app: App, label: string, address: string, sent: Mail[]): Promise<void> {
	assert(
		sent.length === 1 && sent[0]?.to === address,
		`${label}: one mail must go to ${address}, got ${sent.map((mail) => mail.to).join() || 'none'}`,
	);
	assert((await forgot(app, address)).length === 0, `${label}: no reset before the verification`);
	const status = await verify(app, tokenOf(sent[0], 'verify-email') || 'none');
	assert(status === 200, `${label}: the mailed link must verify, got ${status}`);
	const reset = await forgot(app, address);
	assert(
		reset.length === 1 && tokenOf(reset[0], 'reset-password') !== '',
		`${label}: forgot-password must then send a reset link`,
	);
}

async function createAndEditCases(app: App, admin: Admin): Promise<number> {
	const id = await create(app, admin, 'nora');
	assert((await listedAsVerified(app, admin, id)) === false, '1: the list must say unverified');
	await mailToReset(app, '1', 'nora@example.com', await arrived());
	assert((await listedAsVerified(app, admin, id)) === true, '1: the list must say verified');

	const path = `/api/v1/users/${String(id)}`;
	await put(app, path, { username: 'nora2' }, admin.claim, admin.csrf);
	assert((await arrived()).length === 0, '2: an edit that keeps the address must send nothing');
	const email = 'nora@elsewhere.example';
	const edited = await put(app, path, { email }, admin.claim, admin.csrf);
	assert(edited.status === 200, `2: the edit must answer 200, got ${edited.status}`);
	await mailToReset(app, '2', email, await arrived());
	return id;
}

async function resendCases(app: App, admin: Admin, verifiedId: number): Promise<void> {
	const id = await create(app, admin, 'omar');
	const first = tokenOf((await arrived())[0], 'verify-email');
	const answer = await resend(app, admin, id);
	assert(answer.status === 200, `3: a resend must answer 200, got ${answer.status}`);
	const second = tokenOf((await arrived())[0], 'verify-email');
	assert(second !== '' && second !== first, '3: a resend must mail a new link');
	assert((await verify(app, first || 'none')) === 400, '3: the earlier link must no longer work');

	// Read once more, so the profile is cached as unverified when the link is used.
	await get(app, `/api/v1/users/${String(id)}`, admin.claim);
	assert((await verify(app, second || 'none')) === 200, '3: the newest link must work');

	const refusals: [string, Promise<Response>, number][] = [
		['a user verified just now', resend(app, admin, id), 400],
		['a verified user', resend(app, admin, verifiedId), 400],
		['an unknown user', resend(app, admin, 987_654), 404],
		['an equal role', resend(app, admin, admin.claim.id), 403],
		['a missing CSRF token', resend(app, admin, id, ''), 403],
	];
	for (const [label, response, expected] of refusals) {
		const { status } = await response;
		assert(status === expected, `3: ${label} must answer ${expected}, got ${status}`);
	}
	assert((await arrived()).length === 0, '3: a refused resend must send nothing');
}

/** Make the mail server refuse every message by quoting its address, and keep the tokens it saw. */
function refuseMails(): string[] {
	const tokens: string[] = [];
	deliver = (mail) => {
		tokens.push(tokenOf(mail, 'verify-email'));
		const reply = `550 5.1.1 <${mail.to}>: no such user`;
		return Promise.reject(
			Object.assign(new Error(`Can't send mail: ${reply}`), {
				code: 'EENVELOPE',
				rejected: [mail.to],
				response: reply,
				responseCode: 550,
			}),
		);
	};
	return tokens;
}

async function failureCases(app: App, admin: Admin): Promise<void> {
	const release = Promise.withResolvers<void>();
	deliver = () => release.promise;
	const early = await Promise.race([create(app, admin, 'paula'), Bun.sleep(5000)]);
	assert(early !== undefined, '4: a create must answer while the mail server is silent');
	release.resolve();
	assert((await arrived()).length === 1, '4: control: that mail must arrive in the end');

	const tokens = refuseMails();
	logged.length = 0;
	const id = await create(app, admin, 'quinn');
	await settle();
	const failed = await resend(app, admin, id);
	assert(failed.status === 400, `4: a failed resend must answer 400, got ${failed.status}`);
	assert(/could not be sent/.test(await failed.text()), '4: it must say the mail was not sent');
	const log = logged.join('\n');
	assert(log.includes('Failed to send email'), '4: control: a failed send must be logged');
	assert(!log.includes('quinn@example.com'), '4: no log line may hold the address');
	assert(
		tokens.length === 2 && tokens.every((token) => token !== '' && !log.includes(token)),
		'4: no log line may hold a token',
	);
}

async function unconfiguredCases(app: App, admin: Admin): Promise<void> {
	const id = await create(app, admin, 'rosa');
	const response = await resend(app, admin, id);
	assert(response.status === 400, `4: without mail it must answer 400, got ${response.status}`);
	assert(/not configured/.test(await response.text()), '4: it must say mail is not configured');
	assert((await arrived()).length === 0, '4: control: nothing can be sent without mail');
}

const fixture = await startFixture(repoRoot, { disposable: true });
try {
	const { app } = fixture;
	getConfig().security.encryptionKey = randomBytes(32).toString('hex');
	const id = seedUserId('ADMIN');
	const csrf = (await generateAndStoreCsrfToken(id)) ?? '';
	const admin: Admin = { claim: { id, role: 'ADMIN' }, csrf };

	await unconfiguredCases(app, admin);
	await updateSmtpConfig(
		{
			fromAddress: 'noreply@example.com',
			host: 'smtp.example.com',
			password: randomBytes(12).toString('hex'),
			user: 'mailer@example.com',
		},
		seedUserId('SYSOP'),
	);
	await resendCases(app, admin, await createAndEditCases(app, admin));
	await failureCases(app, admin);
	await settle();
} finally {
	await fixture.dispose();
}

if (failures.length > 0) {
	console.error('[FAIL] admin email verification:');
	for (const failure of failures) console.error(`  - ${failure}`);
	exit(1);
}
console.log('[OK] accounts an administrator creates or edits can verify their address.');
