#!/usr/bin/env bun
/**
 * Regression coverage for the SMTP config routes returning the stored settings row
 * (audit-secret-handling-retention-1790887884-put-settings-smtp-config-returns-the-raw-settings-row-
 * including-the-encrypted-sm).
 *
 * PUT /api/v1/settings/smtp/config returned what updateSmtpConfig returned, which was the settings
 * row itself: its value is the stored JSON holding the AES-GCM ciphertext of the SMTP password, and
 * its shape was neither the masked one the route documents nor the SmtpConfig the frontend reads.
 *
 * Runs in-process against a migrated temp database through the real API app, as a seeded SYSOP,
 * with a run-time encryption key and password. It asserts:
 *  1. PUT answers 200 with exactly the masked configuration: the fields it set, password '***', and
 *     none of the settings row's own fields (key, value, isEncrypted, updatedBy).
 *  2. Neither the plaintext password nor the ciphertext the row now stores appears in its body.
 *  3. GET answers with the same masked configuration.
 *  4. The stored row really does hold the password encrypted, so the check in 2 is meaningful.
 *  5. A stored password that can't be decrypted is not "configured": the status says so, a test send
 *     answers 400 and records nothing. With the right key both flags are true again.
 *
 * And for the generic settings route beside it: a value its reader can't use is refused with 400
 * and leaves the stored value, and every value the settings pages send is accepted.
 */
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { getConfig, initializeConfig } from '../backend/src/config/configLoader.ts';
import { getAppSlug, loadDefaults } from '../backend/src/config/configUtils.ts';
import { createApiApp } from '../backend/src/create-api-app.ts';
import { getDb } from '../backend/src/db/index.ts';
import { users } from '../backend/src/db/schema/users.ts';
import { signAccessToken } from '../backend/src/plugins/auth.ts';
import { generateAndStoreCsrfToken } from '../backend/src/plugins/csrf.ts';
import { getByKeyRaw, seedDefault } from '../backend/src/services/settingsService.ts';
import { SMTP_CONFIG_KEY } from '../backend/src/services/smtp/smtpConfigService.ts';
import {
	getUserUiSettings,
	updateUserUiSettings,
} from '../backend/src/services/user/userSettingsService.ts';
import { startTempDatabase } from './lib/temp-db-app.ts';
import { applyEphemeralAuthKeys } from './lib/test-auth-keys.ts';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SYSOP_ID = 1;
const failures: string[] = [];
let checks = 0;
function assert(condition: boolean, message: string): void {
	checks += 1;
	if (!condition) failures.push(message);
}

const password = `smtp-${randomBytes(12).toString('hex')}`;
const update = {
	fromAddress: 'noreply@example.com',
	fromName: 'Teardown Test',
	host: 'smtp.example.com',
	password,
	port: 2525,
	secure: true,
	user: 'mailer@example.com',
};
const ROW_FIELDS = ['key', 'value', 'isEncrypted', 'updatedBy', 'updatedAt', 'description'];

async function exercise(): Promise<void> {
	getDb()
		.insert(users)
		.values({
			email: 'sysop@example.com',
			id: SYSOP_ID,
			passwordHash: 'x',
			role: 'SYSOP',
			username: 'sysop',
		})
		.run();
	const config = getConfig();
	const app = createApiApp();
	const token = signAccessToken({ id: SYSOP_ID, role: 'SYSOP' });
	const csrf = (await generateAndStoreCsrfToken(SYSOP_ID)) ?? '';
	const headers = {
		cookie: `${config.security.authCookieName}=${token}`,
		origin: config.server.frontendUrl,
	};
	const url = 'http://localhost/api/v1/settings/smtp/config';

	// 1 and 2: PUT answers with the masked configuration, nothing secret.
	const put = await app.handle(
		new Request(url, {
			body: JSON.stringify(update),
			headers: { ...headers, 'content-type': 'application/json', 'X-CSRF-Token': csrf },
			method: 'PUT',
		}),
	);
	const putText = await put.text();
	assert(
		put.status === 200,
		`PUT answers 200, got ${String(put.status)} ${putText.slice(0, 200)}`,
	);
	const putData = (JSON.parse(putText) as { data?: Record<string, unknown> }).data ?? {};
	assert(
		putData.password === '***',
		`PUT masks the password, got ${JSON.stringify(putData.password)}`,
	);
	for (const [field, value] of Object.entries(update)) {
		if (field === 'password') continue;
		assert(
			putData[field] === value,
			`PUT returns ${field} as set, got ${JSON.stringify(putData[field])}`,
		);
	}
	for (const field of ROW_FIELDS) {
		assert(!(field in putData), `PUT does not return the settings row's ${field}`);
	}
	assert(!putText.includes(password), 'the plaintext password is nowhere in the PUT body');

	// 4: the stored row holds the password encrypted, and 2: that ciphertext is not in the body.
	const row = getByKeyRaw(SMTP_CONFIG_KEY);
	const stored = (JSON.parse(row?.value ?? '{}') as { password?: string }).password ?? '';
	assert(row?.isEncrypted === true, 'the stored smtp_config row is marked encrypted');
	assert(
		stored !== '' && stored !== password,
		'the stored password is ciphertext, not the plaintext',
	);
	assert(
		stored === '' || !putText.includes(stored),
		'the stored ciphertext is nowhere in the PUT body',
	);

	// 3: GET answers with the same masked configuration.
	const get = await app.handle(new Request(url, { headers, method: 'GET' }));
	const getText = await get.text();
	assert(get.status === 200, `GET answers 200, got ${String(get.status)}`);
	const getData = (JSON.parse(getText) as { data?: Record<string, unknown> }).data ?? {};
	assert(
		JSON.stringify(getData) === JSON.stringify(putData),
		'GET returns the same masked configuration as PUT',
	);
	assert(
		!getText.includes(password) && !getText.includes(stored),
		'GET carries neither the password nor its ciphertext',
	);

	const send: Send = (method, path, body) =>
		app.handle(
			new Request(`http://localhost/api/v1/settings/${path}`, {
				...(body ? { body: JSON.stringify(body) } : {}),
				headers: { ...headers, 'content-type': 'application/json', 'X-CSRF-Token': csrf },
				method,
			}),
		);
	await readinessCases(send);
	await settingValueCases(send);
}

type Send = (method: string, path: string, body?: object) => Promise<Response>;

/** 5: readiness is what a send would find, not whether something is stored. */
async function readinessCases(send: Send): Promise<void> {
	const { security } = getConfig();
	const key = security.encryptionKey;
	const realNow = Date.now;
	const status = async () => {
		const { data } = (await (await send('GET', 'email/status')).json()) as {
			data: { canSend: boolean; configured: boolean; lastTestAt: null | string };
		};
		return JSON.stringify([data.configured, data.canSend, data.lastTestAt]);
	};
	try {
		// The configuration is kept for five minutes, so each new key is looked at after that.
		security.encryptionKey = randomBytes(32).toString('hex');
		Date.now = () => realNow() + 6 * 60_000;
		const unreadable = await status();
		assert(
			unreadable === '[false,false,null]',
			`an unreadable password reads as ${unreadable}`,
		);
		const test = await send('POST', 'smtp/test', { testEmail: 'someone@example.com' });
		assert(test.status === 400, `its test send answers 400, got ${String(test.status)}`);
		assert((await status()) === unreadable, 'a test that was never sent is not recorded');
		security.encryptionKey = key;
		Date.now = () => realNow() + 12 * 60_000;
		const readable = await status();
		assert(readable === '[true,true,null]', `a readable password reads as ${readable}`);
	} finally {
		Date.now = realNow;
		security.encryptionKey = key;
	}
}

/** The generic settings route stores only what the reader of that key can use. */
async function settingValueCases(send: Send): Promise<void> {
	const FLAG = 'app.workspaces_enabled';
	const MAIL = 'app.notification_default_email';
	const LAYOUT = 'app.default_layout_mode';
	for (const [settingKey, value, expected] of [
		[FLAG, 'false', 200],
		[FLAG, 'yes', 400],
		[FLAG, '"true"', 400],
		[FLAG, '1', 400],
		[MAIL, 'true', 200],
		[MAIL, 'null', 400],
		[LAYOUT, '"topbar"', 200],
		[LAYOUT, 'topbar', 400],
		[LAYOUT, '"left"', 400],
		[LAYOUT, 'true', 400],
	] as const) {
		const before = getByKeyRaw(settingKey)?.value;
		const { status } = await send('PUT', settingKey, { value });
		assert(status === expected, `${settingKey}=${value} answers ${String(status)}`);
		const stored = getByKeyRaw(settingKey)?.value;
		const wanted = expected === 200 ? value : before;
		assert(stored === wanted, `${settingKey}=${value} left ${String(stored)} stored`);
	}
	// The default is now "topbar". It reaches whoever has no layout of their own.
	const layoutOf = (userId: number): string => getUserUiSettings(userId).layoutMode;
	assert(layoutOf(901) === 'topbar', `a new account starts with ${layoutOf(901)}`);
	seedDefault('user_settings_902', { theme: 'dark' }, 'Without a layout');
	assert(layoutOf(902) === 'topbar', `an account without a layout gets ${layoutOf(902)}`);
	updateUserUiSettings(903, { layoutMode: 'sidebar' }, SYSOP_ID);
	assert(layoutOf(903) === 'sidebar', `a saved layout became ${layoutOf(903)}`);
}

/**
 * A throwaway config from defaults, with the app's environment overrides dropped, so neither the
 * checkout's config nor its split-secrets file is read or created, and none can change the result
 * behind the step's cache key (the pattern test-totp-replay.ts uses; Roger #68720).
 */
function initializeIsolatedConfig(): void {
	const envPrefix = `${getAppSlug(loadDefaults()).toUpperCase().replace(/-/g, '_')}_`;
	for (const name of Object.keys(process.env)) {
		if (name.toUpperCase().startsWith(envPrefix)) delete process.env[name];
	}
	const configDir = mkdtempSync(join(tmpdir(), 'spernakit-smtp-config-cfg-'));
	try {
		initializeConfig(configDir);
	} finally {
		rmSync(configDir, { force: true, recursive: true });
	}
}

async function run(): Promise<void> {
	initializeIsolatedConfig();
	const config = getConfig();
	applyEphemeralAuthKeys(config.security);
	config.security.encryptionKey = randomBytes(32).toString('hex');
	config.rateLimit.enabled = false;
	const db = startTempDatabase(repoRoot, 'spernakit-smtp-config-');
	try {
		await exercise();
	} finally {
		await db.dispose();
	}

	if (failures.length === 0) {
		console.log(`[OK] smtp-config-masked: ${String(checks)} assertions.`);
		process.exit(0);
	}
	console.error('[FAIL] smtp-config-masked:');
	for (const failure of failures) console.error(' -', failure);
	process.exit(1);
}

run().catch((err: unknown) => {
	console.error('Fatal error in test-smtp-config-masked:', err);
	process.exit(1);
});
