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
import { authOAuthRoutes } from '../../backend/src/routes/auth/oauth.ts';
import { updateOAuthProviderSettings } from '../../backend/src/services/oauth/oauthProviderSettingsService.ts';
import { logger } from '../../backend/src/utils/logger.ts';
import { applyEphemeralAuthKeys } from './test-auth-keys.ts';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const CALLBACK_URL = 'http://localhost/api/auth/oauth/google/callback';

/** The owner who seeds the world and changes its settings. */
export const OWNER_ID = 1;

/** The configured site address, which every page the callback opens must start with. */
export function pageUrl(path: string): string {
	return `${getConfig().server.frontendUrl}${path}`;
}

export interface Profile {
	email: string;
	id: string;
}

export interface Logged {
	fields: Record<string, unknown>;
	level: 'error' | 'warn';
	message: string;
}

/** The callback's real HTTP response: a handler can ask for a redirect that is never sent. */
export interface SignInResult {
	body: unknown;
	cookies: string[];
	location: null | string;
	logs: Logged[];
	status: number;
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

/** One sign-in through the real redirect and callback routes, as a browser would make it. */
export async function signIn(as: Profile): Promise<SignInResult> {
	profile = as;
	const start = await authOAuthRoutes.handle(new Request('http://localhost/auth/oauth/google'));
	const providerUrl = start.headers.get('location');
	if (start.status !== 302 || !providerUrl?.startsWith('https://accounts.google.com/')) {
		throw new Error(
			`Starting a sign-in must redirect to Google, got ${String(start.status)} ${String(providerUrl)}`,
		);
	}
	const state = new URL(providerUrl).searchParams.get('state') ?? '';
	const bind = start.headers.getSetCookie()[0]?.split(';')[0] ?? '';

	const from = logged.length;
	const query = new URLSearchParams({ code: 'synthetic-code', state });
	const response = await authOAuthRoutes.handle(
		new Request(`http://localhost/auth/oauth/google/callback?${query.toString()}`, {
			headers: { cookie: bind },
		}),
	);
	const text = await response.text();
	return {
		body: text ? (JSON.parse(text) as unknown) : undefined,
		cookies: response.headers.getSetCookie(),
		location: response.headers.get('location'),
		logs: logged.slice(from),
		status: response.status,
	};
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
