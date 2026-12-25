#!/usr/bin/env bun
/**
 * Gate: a signed-in session cannot guess the account's password or MFA codes without limit
 * (`.aidd/features/rate-limiting`).
 *
 * The defect: changing the password, changing the email and setting up MFA each ask for the current
 * password again, and a wrong one was refused without being counted. Whoever held a stolen session
 * got the global allowance of hundreds of guesses, one route after the other. Runs the real
 * application in process against a throwaway database, with the global limiter on:
 *  1. The three routes share one budget: tries spread over them are refused 429 with Retry-After
 *     once it is spent, on each of them, and even with the right password.
 *  2. Tries sent side by side are all counted.
 *  3. Another user is unaffected, and the owner can still sign in.
 *  4. A right password gives the budget back, also when the request is then refused for something
 *     else.
 *  5. The database backend counts and gives back in the same way.
 *  6. Disabling MFA and replacing the recovery codes share a budget of their own for codes, also with
 *     both rate limit switches off. It leaves the password and the second step of a sign-in alone,
 *     and confirming the setup is not counted.
 */
import { resolve } from 'node:path';
import { exit } from 'node:process';

import type { UserRole } from '../backend/src/types/roles.ts';

import { getConfig } from '../backend/src/config/configLoader.ts';
import { STEP_UP_MAX_ATTEMPTS, STEP_UP_WINDOW_MS } from '../backend/src/constants/rateLimit.ts';
import { getDb } from '../backend/src/db/index.ts';
import { users } from '../backend/src/db/schema/users.ts';
import { generateAndStoreCsrfToken } from '../backend/src/plugins/csrf.ts';
import {
	type App,
	type Claim,
	post,
	put,
	seedUserId,
	startFixture,
} from './lib/auth-ordering-fixture.ts';
import { base32Decode, PERIOD_MS, totpCode } from './lib/totp-replay-races.ts';

const RIGHT = 'Right1!password-fixture';
const WRONG = 'Wrong1!password-fixture';

const failures: string[] = [];
function assert(condition: boolean, message: string): void {
	if (!condition) failures.push(message);
}

interface Session {
	claim: Claim;
	csrf: string;
}

async function session(role: UserRole): Promise<Session> {
	const claim = { id: seedUserId(role), role };
	return { claim, csrf: (await generateAndStoreCsrfToken(claim.id)) ?? '' };
}

type Ask = (app: App, who: Session, password: string) => Promise<Response>;

/** Every request here is refused after its password check, so no try changes the account. */
const changePassword: Ask = (app, { claim, csrf }, currentPassword) =>
	put(app, '/api/v1/users/me/password', { currentPassword, newPassword: RIGHT }, claim, csrf);
const setUpMfa: Ask = (app, { claim, csrf }, currentPassword) =>
	post(app, '/api/v1/auth/mfa/setup', { currentPassword }, claim, csrf);

/** Asks to move to an address another account holds, which is refused once the password is right. */
function changeEmailTo(newEmail: string): Ask {
	return (app, { claim, csrf }, currentPassword) =>
		post(app, '/api/v1/users/me/email-change', { currentPassword, newEmail }, claim, csrf);
}

const sendCode =
	(path: string): Ask =>
	(app, { claim, csrf }, code) =>
		post(app, `/api/v1/auth/mfa/${path}`, { code }, claim, csrf);
/** Six digits, as the routes require. That it is right by chance is one in some ten thousand runs. */
const WRONG_CODE = '000000';
const confirmMfa = sendCode('verify-setup');
const disableMfa = sendCode('disable');
const replaceCodes = sendCode('recovery-codes');

async function expectRefused(label: string, response: Response): Promise<void> {
	assert(response.status === 429, `${label}: must be 429, got ${String(response.status)}`);
	const wait = Number(response.headers.get('Retry-After') ?? 0);
	const windowSeconds = STEP_UP_WINDOW_MS / 1000;
	assert(wait > 0 && wait <= windowSeconds, `${label}: Retry-After is ${String(wait)}`);
	const { code } = (await response.json()) as { code?: string };
	assert(code === 'RATE_LIMIT_EXCEEDED', `${label}: code is ${String(code)}`);
}

async function expectWrong(label: string, response: Response): Promise<void> {
	const { code } = (await response.json()) as { code?: string };
	assert(
		response.status === 400 && code === 'AUTH_CURRENT_PASSWORD_INVALID',
		`${label}: must be 400 for a wrong password, got ${String(response.status)} ${String(code)}`,
	);
}

/** Spend `count` tries with a wrong password, taking the routes in turn. */
async function spend(app: App, who: Session, asks: Ask[], count: number): Promise<void> {
	for (let i = 0; i < count; i += 1) {
		const ask = asks[i % asks.length] ?? changePassword;
		await expectWrong(`try ${String(i + 1)}`, await ask(app, who, WRONG));
	}
}

async function run(app: App): Promise<void> {
	const config = getConfig();
	config.rateLimit.enabled = true;
	// The per-address sign-in limit covers MFA setup too, and every request here has one address.
	config.rateLimit.authEnabled = false;
	config.rateLimit.maxRequests = 1000;
	config.rateLimit.backend = 'memory';

	// A cheap hash: about a hundred passwords are compared here, and the hash is not under test.
	const passwordHash = await Bun.password.hash(RIGHT, { algorithm: 'bcrypt', cost: 4 });
	getDb().update(users).set({ passwordChangedAt: null, passwordHash }).run();
	const rows = getDb().select().from(users).all();
	const owner = await session('OPERATOR');
	const other = await session('MANAGER');
	const taken = rows.find((row) => row.id === other.claim.id)?.email ?? '';
	const username = rows.find((row) => row.id === owner.claim.id)?.username ?? '';
	const changeEmail = changeEmailTo(taken);
	const asks = [changePassword, changeEmail, setUpMfa];

	// 1. One budget for the three routes.
	await spend(app, owner, asks, STEP_UP_MAX_ATTEMPTS);
	await expectRefused('change password', await changePassword(app, owner, WRONG));
	await expectRefused('change email', await changeEmail(app, owner, WRONG));
	await expectRefused('MFA setup', await setUpMfa(app, owner, WRONG));
	await expectRefused('the right password', await changePassword(app, owner, RIGHT));

	// 3. Nobody else pays for it, and the owner is not locked out of signing in.
	await expectWrong('another user', await changePassword(app, other, WRONG));
	const signIn = await post(app, '/api/v1/auth/login', { password: RIGHT, username });
	assert(signIn.status === 200, `the owner must still sign in, got ${String(signIn.status)}`);

	// 2. A burst cannot slip past the count while the first password is still being compared.
	const burst = await Promise.all(
		Array.from({ length: STEP_UP_MAX_ATTEMPTS + 5 }, () => changePassword(app, other, WRONG)),
	);
	const checked = burst.filter((response) => response.status === 400).length;
	assert(
		checked === STEP_UP_MAX_ATTEMPTS - 1,
		`a burst after one try must check ${String(STEP_UP_MAX_ATTEMPTS - 1)} more, got ${String(checked)}`,
	);

	// 4 and 5. A right password gives the budget back on each route, in both backends.
	for (const [backend, role] of [
		['memory', 'VIEWER'],
		['database', 'ADMIN'],
	] as const) {
		config.rateLimit.backend = backend;
		const who = await session(role);
		for (const [name, ask, status] of [
			['change password', changePassword, 400],
			['change email', changeEmail, 409],
			['MFA setup', setUpMfa, 200],
		] as const) {
			const label = `${backend}, ${name}`;
			await spend(app, who, [ask], STEP_UP_MAX_ATTEMPTS - 1);
			const right = await ask(app, who, RIGHT);
			const { code } = (await right.json()) as { code?: string };
			assert(
				right.status === status && code !== 'AUTH_CURRENT_PASSWORD_INVALID',
				`${label}: the right password must get ${String(status)}, got ${String(right.status)} ${String(code)}`,
			);
		}
		await spend(app, who, asks, STEP_UP_MAX_ATTEMPTS);
		await expectRefused(`${backend}, spent again`, await changePassword(app, who, WRONG));
	}
}

/** Spend `count` tries with a wrong code, taking the routes in turn. */
async function spendCodes(app: App, who: Session, asks: Ask[], count: number): Promise<void> {
	for (let i = 0; i < count; i += 1) {
		const response = await (asks[i % asks.length] ?? disableMfa)(app, who, WRONG_CODE);
		const { code } = (await response.json()) as { code?: string };
		assert(
			response.status === 400 && code === 'AUTH_MFA_INVALID_CODE',
			`code ${String(i + 1)}: must be 400 for a wrong code, got ${String(response.status)} ${String(code)}`,
		);
	}
}

/**
 * Turn MFA on for an account. Each time step's code works once, so the setup takes the previous one.
 *
 * @returns The code for a step counted from now.
 */
async function enroll(app: App, who: Session): Promise<(step: number) => string> {
	const setup = await setUpMfa(app, who, RIGHT);
	const { data } = (await setup.json()) as { data: { secret: string } };
	const key = base32Decode(data.secret);
	await spendCodes(app, who, [confirmMfa], STEP_UP_MAX_ATTEMPTS + 1);
	const now = Math.floor(Date.now() / PERIOD_MS);
	const codeAt = (step: number): string => totpCode(key, now + step);
	const confirmed = await confirmMfa(app, who, codeAt(-1));
	assert(confirmed.status === 200, `confirming the setup got ${String(confirmed.status)}`);
	return codeAt;
}

/** 6. The codes, with both switches off. */
async function runCodes(app: App): Promise<void> {
	const config = getConfig();
	config.rateLimit.enabled = false;
	config.rateLimit.authEnabled = false;
	const both = [disableMfa, replaceCodes];

	config.rateLimit.backend = 'memory';
	const owner = await session('SYSOP');
	const ownerCode = await enroll(app, owner);
	await spendCodes(app, owner, both, STEP_UP_MAX_ATTEMPTS - 1);
	const replaced = await replaceCodes(app, owner, ownerCode(0));
	assert(replaced.status === 200, `the right code must work, got ${String(replaced.status)}`);
	await spendCodes(app, owner, both, STEP_UP_MAX_ATTEMPTS);
	await expectRefused('disable MFA', await disableMfa(app, owner, WRONG_CODE));
	await expectRefused('recovery codes', await replaceCodes(app, owner, WRONG_CODE));
	await expectRefused('the right code', await disableMfa(app, owner, ownerCode(1)));

	await expectWrong('the password', await changePassword(app, owner, WRONG));
	const row = getDb()
		.select()
		.from(users)
		.all()
		.find((user) => user.id === owner.claim.id);
	const login = { password: RIGHT, username: row?.username };
	const first = await post(app, '/api/v1/auth/login', login);
	const { data } = (await first.json()) as { data: { mfaToken?: string } };
	const second = { code: ownerCode(1), mfaToken: data.mfaToken };
	const signedIn = await post(app, '/api/v1/auth/mfa/verify', second);
	assert(signedIn.status === 200, `the owner's sign-in got ${String(signedIn.status)}`);

	config.rateLimit.backend = 'database';
	const other = await session('MANAGER');
	const otherCode = await enroll(app, other);
	await spendCodes(app, other, both, STEP_UP_MAX_ATTEMPTS - 1);
	const off = await disableMfa(app, other, otherCode(0));
	assert(off.status === 200, `disabling with the right code got ${String(off.status)}`);
	await spendCodes(app, other, both, STEP_UP_MAX_ATTEMPTS);
	await expectRefused('database, codes', await replaceCodes(app, other, WRONG_CODE));
}

const fixture = await startFixture(resolve(import.meta.dir, '..'), { disposable: true });
try {
	await run(fixture.app);
	await runCodes(fixture.app);
} finally {
	await fixture.dispose();
}

if (failures.length > 0) {
	console.error(`[FAIL] step-up-rate-limit: ${String(failures.length)} failure(s)`);
	for (const failure of failures) console.error(`  - ${failure}`);
	exit(1);
}
console.log(
	`[OK] step-up-rate-limit: changing the password or email and setting up MFA share ${String(STEP_UP_MAX_ATTEMPTS)} tries at the current password per user, and disabling MFA and replacing recovery codes as many at a code, then answer 429 with Retry-After; a right one gives them back, in both backends`,
);
exit(0);
