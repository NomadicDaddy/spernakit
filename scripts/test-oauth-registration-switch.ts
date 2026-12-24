#!/usr/bin/env bun
/**
 * Gate: OAuth sign-in honours the self-registration switch
 * (remediation-20261205-oauth-first-sign-in-ignores-the-self-registration-switch).
 *
 * The defect: POST /auth/register refused when `selfRegistrationEnabled` was false, but the OAuth
 * callback created a VIEWER user, linked the provider account and joined the default workspace
 * for any profile that matched no linked account and no user, so anyone with a provider account
 * got in while registration was off. Its email-collision refusal also told the user to link the
 * provider from account settings, a feature Spernakit doesn't have.
 *
 * Runs through the real redirect and callback routes and reads their HTTP responses, in the world
 * scripts/lib/oauth-registration-world.ts builds: a temp-file SQLite database, Google configured with
 * synthetic credentials, and its endpoints answered in-process, so no request leaves the process.
 * It checks:
 *  1. switch off, new profile: no user, OAuth row or membership is written, the response is the
 *     usual 400 AUTH_OAUTH_FAILED, and the log records AUTH_REGISTRATION_DISABLED;
 *  2. switch off, linked account: the user signs in (session cookies, redirect to the callback
 *     page) and the stored tokens are replaced; MFA is asked for first, before any cookie;
 *  3. switch off, soft-deleted link whose user changed email: refused as a new account;
 *  4. switch on, new profile: one VIEWER user, one OAuth row and a default-workspace membership;
 *  5. email collision: refused with nothing written, and the message promises no linking feature.
 * Every refusal's log line carries the code and provider only: no email, token or error object.
 */
import { getConfig } from '../backend/src/config/configLoader.ts';
import { eq, getDb } from '../backend/src/db/index.ts';
import { mfaSettings } from '../backend/src/db/schema/mfaSettings.ts';
import { oauthAccounts } from '../backend/src/db/schema/oauthAccounts.ts';
import { users } from '../backend/src/db/schema/users.ts';
import { updateAuthSettings } from '../backend/src/services/auth/authSecurityService.ts';
import { linkAccountOrCreateUser } from '../backend/src/services/oauth/oauthAccountService.ts';
import { decrypt } from '../backend/src/utils/encryption.ts';
import { isOAuthRefusalError } from '../backend/src/utils/errorTypes.ts';
import {
	inWorld,
	lastAccessToken,
	type Logged,
	loggedLines,
	OWNER_ID,
	pageUrl,
	rows,
	signIn,
} from './lib/oauth-registration-world.ts';

const failures: string[] = [];
let checks = 0;

function check(condition: boolean, message: string): void {
	checks += 1;
	if (!condition) failures.push(message);
}

function errorCode(body: unknown): unknown {
	return (body as { code?: unknown } | undefined)?.code;
}

function checkRefusalLog(logs: Logged[], code: string, label: string): void {
	const line = logs.find((entry) => entry.message === 'OAuth sign-in refused');
	check(line?.level === 'warn', `${label}: the refusal must be logged at warn`);
	check(
		line?.fields.code === code,
		`${label}: the log must record ${code}, got ${String(line?.fields.code)}`,
	);
	check(line?.fields.provider === 'google', `${label}: the log must name the provider`);
	const keys = Object.keys(line?.fields ?? {})
		.sort()
		.join(',');
	check(
		keys === 'code,provider',
		`${label}: the log must carry code and provider only, got ${keys}`,
	);
	check(
		!logs.some((entry) => entry.level === 'error'),
		`${label}: a refusal must not log an error`,
	);
}

async function checkSwitchOff(): Promise<void> {
	updateAuthSettings({ selfRegistrationEnabled: false }, OWNER_ID);
	const before = rows();
	const result = await signIn({ email: 'newcomer@example.com', id: 'g-new' });
	check(
		result.status === 400,
		`Switch off: a new profile must get 400, got ${String(result.status)}`,
	);
	check(
		errorCode(result.body) === 'AUTH_OAUTH_FAILED',
		'Switch off: the response code must stay AUTH_OAUTH_FAILED',
	);
	check(
		JSON.stringify(rows()) === JSON.stringify(before),
		'Switch off: a new profile must write no user, link or membership',
	);
	checkRefusalLog(result.logs, 'AUTH_REGISTRATION_DISABLED', 'Switch off');
}

async function checkLinkedStillSignsIn(): Promise<void> {
	const db = getDb();
	const member = db
		.insert(users)
		.values({
			email: 'member@example.com',
			passwordHash: 'unused',
			role: 'VIEWER',
			username: 'member',
		})
		.returning()
		.get();
	db.insert(oauthAccounts)
		.values({
			accessTokenEncrypted: 'old',
			createdBy: member.id,
			profile: {},
			provider: 'google',
			providerAccountId: 'g-member',
			userId: member.id,
		})
		.run();

	const before = rows();
	const result = await signIn({ email: 'member@example.com', id: 'g-member' });
	check(
		result.status === 302,
		`Linked: the callback must succeed, got status ${String(result.status)}`,
	);
	check(
		result.location === pageUrl('/auth/callback'),
		`Linked: must redirect to the page that signs the browser in, got ${String(result.location)}`,
	);
	check(
		result.cookies.some((cookie) =>
			cookie.startsWith(`${getConfig().security.authCookieName}=`),
		),
		'Linked: a session must be issued as login cookies',
	);
	// Membership is not compared: sign-in already joins a linked user to the default workspace if absent.
	const after = rows();
	check(
		after.users === before.users && after.links === before.links,
		'Linked: signing in must create no user or link',
	);
	const link = db
		.select()
		.from(oauthAccounts)
		.where(eq(oauthAccounts.providerAccountId, 'g-member'))
		.get();
	check(
		(await decrypt(link?.accessTokenEncrypted ?? '')) === lastAccessToken(),
		'Linked: the stored access token must be replaced',
	);
}

/** A required password change also starts at the callback page; MFA comes before any session. */
async function checkOtherDestinations(): Promise<void> {
	const db = getDb();
	const profile = { email: 'member@example.com', id: 'g-member' };
	const { id: userId } = db
		.update(users)
		.set({ requiresPasswordChange: true })
		.where(eq(users.email, profile.email))
		.returning()
		.get();
	const change = await signIn(profile);
	check(
		change.location === pageUrl('/auth/callback'),
		`Password change: got ${String(change.location)}`,
	);

	const now = new Date();
	const mfa = { createdAt: now, isEnabled: true, secretEncrypted: 'x', updatedAt: now, userId };
	db.insert(mfaSettings).values(mfa).run();
	const { cookies, location } = await signIn(profile);
	check(
		location?.startsWith(pageUrl('/mfa-verify#mfaToken=')) === true && cookies.length === 0,
		`MFA: must redirect to the code page without cookies, got ${String(location)}`,
	);
}

async function checkDeletedLinkIsNew(): Promise<void> {
	const db = getDb();
	const moved = db
		.insert(users)
		.values({
			email: 'moved-now@example.com',
			passwordHash: 'unused',
			role: 'VIEWER',
			username: 'moved',
		})
		.returning()
		.get();
	db.insert(oauthAccounts)
		.values({
			accessTokenEncrypted: 'old',
			createdBy: moved.id,
			isDeleted: true,
			profile: {},
			provider: 'google',
			providerAccountId: 'g-moved',
			userId: moved.id,
		})
		.run();

	const before = rows();
	const result = await signIn({ email: 'moved-then@example.com', id: 'g-moved' });
	check(result.status === 400, 'Deleted link: the profile must be refused as a new account');
	check(
		JSON.stringify(rows()) === JSON.stringify(before),
		'Deleted link: nothing must be written',
	);
	checkRefusalLog(result.logs, 'AUTH_REGISTRATION_DISABLED', 'Deleted link');
}

async function checkCollisionWording(): Promise<void> {
	const before = rows();
	const result = await signIn({ email: 'member@example.com', id: 'g-other' });
	check(result.status === 400, 'Collision: an existing email must be refused');
	check(JSON.stringify(rows()) === JSON.stringify(before), 'Collision: nothing must be written');
	checkRefusalLog(result.logs, 'AUTH_OAUTH_FAILED', 'Collision');

	let message = '';
	try {
		await linkAccountOrCreateUser(
			'google',
			{ accessToken: 'a' },
			{
				email: 'member@example.com',
				emailVerified: true,
				name: 'x',
				providerAccountId: 'g-other',
			},
		);
	} catch (err) {
		message = isOAuthRefusalError(err) ? err.message : `not a refusal: ${String(err)}`;
	}
	check(
		/existing credentials/i.test(message) && /administrator/i.test(message),
		`Collision: the message must point to existing credentials or an administrator, got "${message}"`,
	);
	check(
		!/link|account settings/i.test(message),
		`Collision: the message must promise no linking feature, got "${message}"`,
	);
}

async function checkSwitchOn(): Promise<void> {
	updateAuthSettings({ selfRegistrationEnabled: true }, OWNER_ID);
	const before = rows();
	const result = await signIn({ email: 'welcome@example.com', id: 'g-welcome' });
	check(
		result.location === pageUrl('/auth/callback') && result.status === 302,
		'Switch on: a new profile must sign in',
	);
	const after = rows();
	check(
		after.users === before.users + 1 && after.links === before.links + 1,
		'Switch on: one user and one link must be created',
	);
	check(
		after.members === before.members + 1,
		'Switch on: the user must join the default workspace',
	);
	const created = getDb()
		.select()
		.from(users)
		.where(eq(users.email, 'welcome@example.com'))
		.get();
	check(
		created?.role === 'VIEWER',
		`Switch on: the new user must be a VIEWER, got ${String(created?.role)}`,
	);
}

async function run(): Promise<void> {
	await inWorld(async () => {
		await checkSwitchOff();
		await checkLinkedStillSignsIn();
		await checkOtherDestinations();
		await checkDeletedLinkIsNew();
		await checkCollisionWording();
		await checkSwitchOn();
	});

	if (failures.length === 0) {
		console.log(`OAuth registration switch checks passed (${String(checks)} assertions).`);
		return;
	}
	console.error('[FAIL] OAuth registration switch regression:');
	for (const failure of failures) console.error(' -', failure);
	for (const entry of loggedLines().filter((line) => line.level === 'error')) {
		console.error('   logged error:', entry.message, String(entry.fields.error));
	}
	process.exit(1);
}

run().catch((err: unknown) => {
	console.error('Fatal error in test-oauth-registration-switch:', err);
	process.exit(1);
});
