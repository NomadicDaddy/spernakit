#!/usr/bin/env bun
/**
 * Gate: an unreadable authentication settings row never reopens self-registration
 * (remediation-20261222-unreadable-auth-settings-reopen-self-registration).
 *
 * The defect: getAuthSettings read the `authentication` row through parseSettingsJson, which
 * returns the defaults whole when the JSON doesn't parse or any field fails the schema. The
 * default selfRegistrationEnabled is true, so a corrupted or hand-edited row quietly reopened
 * POST /auth/register and OAuth first sign-in, and dropped every other value an administrator set.
 *
 * Runs in the world scripts/lib/oauth-registration-world.ts builds (a temp-file SQLite database,
 * Google with synthetic credentials answered in-process), writes the raw row through the settings
 * service, and moves the clock past the 60 s settings cache between cases. It checks:
 *  1. a NULL, empty or blank value, invalid JSON and a non-object row: registration reads closed, POST
 *     /auth/register answers 403 AUTH_REGISTRATION_DISABLED, OAuth first sign-in writes nothing,
 *     and one error line names the key and the reason, even across two reads in one cache window;
 *  2. one rejected boolean beside a valid number: registration is closed and the number is kept;
 *  3. one rejected number beside registration off, on or missing: registration is closed in all
 *     three, and the number takes its default;
 *  4. an absent row: the defaults seed, nothing is logged, and registration is open, so POST
 *     /auth/register and OAuth first sign-in both create an account;
 *  5. a partial save over an unreadable row repairs it, one warning names the fields stored with
 *     their fallback values, and neither the next read nor the next save logs anything.
 */
import { Elysia } from 'elysia';

import { getConfig } from '../backend/src/config/configLoader.ts';
import { eq, getDb } from '../backend/src/db/index.ts';
import { settings } from '../backend/src/db/schema/settings.ts';
import { authRegisterRoutes } from '../backend/src/routes/auth/register.ts';
import {
	getAuthSettings,
	updateAuthSettings,
} from '../backend/src/services/auth/authSecurityService.ts';
import { DEFAULT_AUTH_SECURITY_SETTINGS } from '../backend/src/services/auth/authSettingsRead.ts';
import { settingsCache } from '../backend/src/services/settings/settingsQueries.ts';
import { update } from '../backend/src/services/settingsService.ts';
import {
	inWorld,
	type Logged,
	loggedLines,
	OWNER_ID,
	pageUrl,
	rows,
	signIn,
} from './lib/oauth-registration-world.ts';

const failures: string[] = [];
let checks = 0;
let registrations = 0;
const realNow = Date.now;
let clockOffset = 0;

function check(condition: boolean, message: string): void {
	checks += 1;
	if (!condition) failures.push(message);
}

/** Move the clock past the settings cache, so the next read goes to the database. */
function expireCache(): void {
	clockOffset += 61_000;
	Date.now = () => realNow() + clockOffset;
}

function writeRow(value: string): void {
	update({
		description: 'Authentication security settings',
		key: 'authentication',
		updatedBy: OWNER_ID,
		value,
	});
	expireCache();
}

function unreadableLines(from: number): Logged[] {
	return loggedLines()
		.slice(from)
		.filter((entry) => entry.fields.settingsKey === 'authentication');
}

async function register(): Promise<{ code: unknown; status: number }> {
	registrations += 1;
	const app = new Elysia().use(authRegisterRoutes);
	const password = 'Synthetic-Pass-1';
	const response = await app.handle(
		new Request('http://localhost/auth/register', {
			body: JSON.stringify({
				confirmPassword: password,
				email: `newcomer${registrations}@example.com`,
				password,
				username: `newcomer${registrations}`,
			}),
			headers: { 'content-type': 'application/json', origin: getConfig().server.frontendUrl },
			method: 'POST',
		}),
	);
	const body = (await response.json().catch(() => ({}))) as { code?: unknown };
	return { code: body.code, status: response.status };
}

async function checkClosed(label: string, reason: RegExp): Promise<void> {
	const from = loggedLines().length;
	check(!getAuthSettings().selfRegistrationEnabled, `${label}: registration must read closed`);
	getAuthSettings();
	const lines = unreadableLines(from);
	check(lines.length === 1, `${label}: one log line per cache load, got ${lines.length}`);
	check(lines[0]?.level === 'error', `${label}: the line must be logged at error`);
	check(
		reason.test(String(lines[0]?.fields.reason)),
		`${label}: reason ${String(lines[0]?.fields.reason)}`,
	);

	const registered = await register();
	check(
		registered.status === 403,
		`${label}: register must answer 403, got ${registered.status}`,
	);
	check(
		registered.code === 'AUTH_REGISTRATION_DISABLED',
		`${label}: register code must be AUTH_REGISTRATION_DISABLED, got ${String(registered.code)}`,
	);

	const before = rows();
	const slug = label.replaceAll(' ', '-');
	const signedIn = await signIn({ email: `${slug}@example.com`, id: `g-${slug}` });
	check(signedIn.status === 400, `${label}: OAuth first sign-in must be refused`);
	check(
		JSON.stringify(rows()) === JSON.stringify(before),
		`${label}: OAuth first sign-in must write no user, link or membership`,
	);
}

async function checkUnreadableRows(): Promise<void> {
	writeRow('');
	getDb().update(settings).set({ value: null }).where(eq(settings.key, 'authentication')).run();
	settingsCache.delete('authentication');
	await checkClosed('null value', /^empty value$/);

	writeRow('');
	await checkClosed('empty value', /^empty value$/);

	writeRow('  \n');
	await checkClosed('blank value', /^empty value$/);

	writeRow('{"selfRegistrationEnabled": false,');
	await checkClosed('invalid JSON', /^invalid JSON$/);

	writeRow('[]');
	await checkClosed('non-object', /^not an object$/);
}

async function checkRejectedFields(): Promise<void> {
	writeRow(JSON.stringify({ lockoutDurationMinutes: 30, selfRegistrationEnabled: 'yes' }));
	await checkClosed('rejected boolean', /selfRegistrationEnabled/);
	check(
		getAuthSettings().lockoutDurationMinutes === 30,
		'rejected boolean: a valid field must be kept',
	);

	writeRow(JSON.stringify({ maxLoginAttempts: 'x', selfRegistrationEnabled: false }));
	await checkClosed('rejected number', /maxLoginAttempts/);
	const attempts = getAuthSettings().maxLoginAttempts;
	check(
		attempts === DEFAULT_AUTH_SECURITY_SETTINGS.maxLoginAttempts,
		`rejected number: attempts must take its default, got ${attempts}`,
	);

	writeRow(JSON.stringify({ maxLoginAttempts: 'x', selfRegistrationEnabled: true }));
	await checkClosed('rejected number switch on', /maxLoginAttempts/);

	writeRow(JSON.stringify({ maxLoginAttempts: 'x' }));
	await checkClosed('rejected number switch missing', /maxLoginAttempts/);
}

/** Delete the row and clear both cache layers, so the next read finds no row and seeds it. */
function removeRow(): void {
	getDb().delete(settings).where(eq(settings.key, 'authentication')).run();
	settingsCache.delete('authentication');
	expireCache();
}

function rowExists(): boolean {
	return (
		getDb().select().from(settings).where(eq(settings.key, 'authentication')).all().length > 0
	);
}

async function checkAbsentRow(): Promise<void> {
	removeRow();
	const from = loggedLines().length;
	check(
		getAuthSettings().selfRegistrationEnabled,
		'absent row: the seeded defaults must open registration',
	);
	check(unreadableLines(from).length === 0, 'absent row: nothing must be logged');

	removeRow();
	check(!rowExists(), 'absent row: register must start without a row');
	const registered = await register();
	check(
		registered.status === 200 || registered.status === 201,
		`absent row: register must succeed, got ${registered.status}`,
	);

	removeRow();
	check(!rowExists(), 'absent row: OAuth first sign-in must start without a row');
	const before = rows();
	const signedIn = await signIn({ email: 'absent-row@example.com', id: 'g-absent-row' });
	const after = rows();
	check(
		signedIn.location === pageUrl('/auth/callback') && signedIn.status === 302,
		`absent row: OAuth first sign-in must succeed, got status ${String(signedIn.status)}`,
	);
	check(
		after.users === before.users + 1 &&
			after.links === before.links + 1 &&
			after.members === before.members + 1,
		`absent row: OAuth first sign-in must add one user, link and membership, went from ${JSON.stringify(before)} to ${JSON.stringify(after)}`,
	);
}

function checkRepair(): void {
	writeRow('not json');
	getAuthSettings();
	const beforeSave = loggedLines().length;
	updateAuthSettings({ lockoutDurationMinutes: 20 }, OWNER_ID);
	const saveLines = unreadableLines(beforeSave);
	check(saveLines.length === 1, `repair: the save must log one line, got ${saveLines.length}`);
	check(saveLines[0]?.level === 'warn', 'repair: the save must be logged at warn');
	const expected = Object.keys(DEFAULT_AUTH_SECURITY_SETTINGS)
		.filter((field) => field !== 'lockoutDurationMinutes')
		.join(',');
	check(
		String(saveLines[0]?.fields.fields) === expected,
		`repair: the save must name the filled fields, got ${String(saveLines[0]?.fields.fields)}`,
	);

	expireCache();
	const from = loggedLines().length;
	const repaired = getAuthSettings();
	check(repaired.lockoutDurationMinutes === 20, 'repair: the saved value must be read back');
	check(
		!repaired.selfRegistrationEnabled,
		'repair: saving keeps registration closed until opened',
	);
	updateAuthSettings({ lockoutDurationMinutes: 25 }, OWNER_ID);
	check(
		unreadableLines(from).length === 0,
		'repair: a saved row must read and save again without a log line',
	);
}

try {
	await inWorld(async () => {
		await checkUnreadableRows();
		await checkRejectedFields();
		await checkAbsentRow();
		checkRepair();
	});
} finally {
	Date.now = realNow;
}

if (failures.length > 0) {
	console.error(`[FAIL] ${failures.length} of ${checks} unreadable-auth-settings checks failed:`);
	for (const failure of failures) console.error(`  - ${failure}`);
	process.exit(1);
}
console.log(`[OK] unreadable auth settings stay closed (${checks} checks)`);
