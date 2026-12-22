/**
 * The world scripts/test-oauth-registration-switch.ts signs in through: a throwaway temp-file
 * SQLite database with an owner, a default workspace and a Google provider configured with
 * synthetic credentials, Google's token and profile endpoints answered in-process by a stub of
 * global fetch, and the application logger's warn and error lines captured instead of printed.
 * No request leaves the process and no secret material is read.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { getConfig, initializeConfig } from '../../backend/src/config/configLoader.ts';
import { runAutoMigrations } from '../../backend/src/db/autoMigrate.ts';
import { closeDatabase, getDb, initializeDatabase } from '../../backend/src/db/index.ts';
import { oauthAccounts } from '../../backend/src/db/schema/oauthAccounts.ts';
import { users } from '../../backend/src/db/schema/users.ts';
import { workspaceMembers, workspaces } from '../../backend/src/db/schema/workspaces.ts';
import {
	handleOAuthCallback,
	handleOAuthRedirect,
} from '../../backend/src/routes/auth/oauth-handlers.ts';
import { updateOAuthProviderSettings } from '../../backend/src/services/oauth/oauthProviderSettingsService.ts';
import { logger } from '../../backend/src/utils/logger.ts';
import { applyEphemeralAuthKeys } from './test-auth-keys.ts';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const CALLBACK_URL = 'http://localhost/api/auth/oauth/google/callback';

/** The owner who seeds the world and changes its settings. */
export const OWNER_ID = 1;

export interface Profile {
	email: string;
	id: string;
}

export interface Logged {
	fields: Record<string, unknown>;
	level: 'error' | 'warn';
	message: string;
}

export interface SetBag {
	headers: Record<string, number | string>;
	redirect?: string;
	status?: number | string;
}

export interface SignInResult {
	body: unknown;
	logs: Logged[];
	set: SetBag;
}

let profile: Profile = { email: '', id: '' };
let issued = 0;
const logged: Logged[] = [];

/** The access token the stub issued last, as the callback would have stored it. */
export function lastAccessToken(): string {
	return `access-${String(issued)}`;
}

/** Every warn and error line the application logged since the world opened. */
export function loggedLines(): readonly Logged[] {
	return logged;
}

function stubProvider(): void {
	globalThis.fetch = (async (input: Request | string | URL) => {
		const url = input instanceof Request ? input.url : String(input);
		if (url.startsWith('https://oauth2.googleapis.com/token')) {
			issued += 1;
			return Response.json({ access_token: lastAccessToken(), refresh_token: 'refresh' });
		}
		if (url.startsWith('https://www.googleapis.com/oauth2/v2/userinfo')) {
			return Response.json({ ...profile, name: 'Synthetic User', verified_email: true });
		}
		throw new Error(`Unexpected request in test: ${url}`);
	}) as typeof fetch;
}

function captureLog(): void {
	const record =
		(level: Logged['level']) =>
		(fields: Record<string, unknown>, message: string): void => {
			logged.push({ fields, level, message });
		};
	Object.assign(logger, { error: record('error'), warn: record('warn') });
}

/** Row counts of the three tables a first sign-in writes. */
export function rows(): { links: number; members: number; users: number } {
	const db = getDb();
	return {
		links: db.select().from(oauthAccounts).all().length,
		members: db.select().from(workspaceMembers).all().length,
		users: db.select().from(users).all().length,
	};
}

/** One sign-in through the real redirect and callback handlers, as a browser would make it. */
export async function signIn(as: Profile): Promise<SignInResult> {
	profile = as;
	const redirectSet: SetBag = { headers: {} };
	await handleOAuthRedirect({ params: { provider: 'google' }, set: redirectSet });
	const state = new URL(String(redirectSet.redirect)).searchParams.get('state') ?? '';
	const bind = String(redirectSet.headers['set-cookie']).split(';')[0] ?? '';

	const from = logged.length;
	const set: SetBag = { headers: {} };
	const body = await handleOAuthCallback({
		params: { provider: 'google' },
		query: { code: 'synthetic-code', state },
		request: new Request(CALLBACK_URL, { headers: { cookie: bind } }),
		set,
	});
	return { body, logs: logged.slice(from), set };
}

/** Open the world, run the checks in it, and always take it down again. */
export async function inWorld(body: () => Promise<void>): Promise<void> {
	initializeConfig();
	applyEphemeralAuthKeys(getConfig().security);
	const tmpDir = mkdtempSync(join(tmpdir(), 'spernakit-oauth-switch-'));
	const dbPath = join(tmpDir, 'test.db');
	runAutoMigrations(dbPath, join(repoRoot, 'backend', 'drizzle'));
	initializeDatabase(dbPath);
	const realFetch = globalThis.fetch;

	try {
		const db = getDb();
		db.insert(users)
			.values({
				email: 'owner@example.com',
				id: OWNER_ID,
				passwordHash: 'unused',
				role: 'SYSOP',
				username: 'owner',
			})
			.run();
		db.insert(workspaces)
			.values({ isDefault: true, name: 'Default', ownerId: OWNER_ID, slug: 'default' })
			.run();
		await updateOAuthProviderSettings(
			'google',
			{
				callbackUrlOverride: CALLBACK_URL,
				clientId: 'synthetic-id',
				clientSecret: 'synthetic-secret',
				enabled: true,
			},
			OWNER_ID,
		);
		stubProvider();
		captureLog();
		await body();
	} finally {
		globalThis.fetch = realFetch;
		await closeDatabase();
		try {
			rmSync(tmpDir, { force: true, recursive: true });
		} catch {
			// Windows may briefly hold the WAL handle; temp cleanup is best-effort.
		}
	}
}
