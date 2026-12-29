/**
 * The throwaway application the auth gates run their probes against.
 *
 * Standing the app up is a separate concern from the properties under test: a temp-file SQLite
 * database, the seed accounts, and a signed request are all things a gate needs to have before it
 * can ask its question, and none of them are the question. They live here so each gate reads as
 * the sequence of assertions it is. Every auth gate that needs a signed-in request uses it.
 *
 * With `disposable`, it also isolates the boot from the checkout: a throwaway working directory and
 * config directory, and none of the shell's slug-derived secret environment variables. One teardown
 * path covers every outcome (fixture-teardown.ts), and fixture-failure-cleanup.ts holds the
 * assertions that prove it.
 */
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';

import type { UserRole } from '../../backend/src/types/roles.ts';

import { getConfig, initializeConfig } from '../../backend/src/config/configLoader.ts';
import { createApiApp } from '../../backend/src/create-api-app.ts';
import { runAutoMigrations } from '../../backend/src/db/autoMigrate.ts';
import { getDb, initializeDatabase } from '../../backend/src/db/index.ts';
import { users } from '../../backend/src/db/schema/users.ts';
import { seedUsersIfEmpty } from '../../backend/src/db/seed/users.ts';
import { signAccessToken } from '../../backend/src/plugins/auth.ts';
import { getSeedUsersWithPasswords } from '../../backend/src/utils/auth/passwordGenerator.ts';
import {
	assertScratchConfigDir,
	readSlug,
	sanitizeDisposableEnvironment,
} from './disposable-env.ts';
import { teardown } from './fixture-teardown.ts';
import { removeAtExit, seedUserId } from './temp-db-app.ts';
import { applyEphemeralAuthKeys } from './test-auth-keys.ts';

/** Low bcrypt cost: this gate hashes a handful of passwords and is not measuring the hash. */
const SEED_ROUNDS = 4;

type App = ReturnType<typeof createApiApp>;
type Claim = { id: number; role: UserRole };

interface FixtureOptions {
	/** An absolute config directory for initializeConfig to read, or to fill from defaults. */
	configDir?: string;
	/** Boot on a throwaway working directory and config directory inside the temp root. */
	disposable?: boolean;
	/** Test-only: throw once the database and app exist, the latest point a boot can fail. */
	failAfterInit?: boolean;
	/** Test-only: leave the temp root of a failed boot behind, to prove the leak check sees it. */
	keepFailedRoot?: boolean;
	/** What the temp root's name starts with, so a check can tell its own roots from others'. */
	rootPrefix?: string;
}

interface Fixture {
	app: App;
	/** Closes the database, restores the working directory and removes the temp root. */
	dispose: () => Promise<void>;
	slug: string;
	tmpDir: string;
}

/**
 * One request to the representative route.
 *
 * `claim` is what the caller's token says about them, which is deliberately not always the truth:
 * the freshness check below signs a stale role to prove the guard reads the database rather than
 * the token.
 *
 * `csrfToken` is separate from `claim` because being signed in and carrying a CSRF token are two
 * different things, and the ordering gate has to be able to send one without the other.
 */
function post(
	app: App,
	path: string,
	body: unknown,
	claim?: Claim,
	csrfToken?: string,
): Promise<Response> {
	return sendJson(app, 'POST', path, body, claim, csrfToken);
}

/**
 * The same request as `post`, sent as a PUT.
 *
 * Separate rather than a method argument on `post` because every existing caller reads as a
 * POST and should keep reading that way; a gate that needs the other verb says so at the call
 * site.
 *
 * @param app - The running fixture application.
 * @param path - The path to request, including the /api/v1 prefix.
 * @param body - The request body, serialized as JSON.
 * @param claim - The identity to sign into a cookie, or nothing for an anonymous request.
 * @param csrfToken - The CSRF token to send, or nothing to send none.
 * @returns The application’s response.
 */
function put(
	app: App,
	path: string,
	body: unknown,
	claim?: Claim,
	csrfToken?: string,
): Promise<Response> {
	return sendJson(app, 'PUT', path, body, claim, csrfToken);
}

/**
 * The same request as `post`, sent as a PATCH.
 *
 * @param app - The running fixture application.
 * @param path - The path to request, including the /api/v1 prefix.
 * @param body - The request body, serialized as JSON.
 * @param claim - The identity to sign into a cookie, or nothing for an anonymous request.
 * @param csrfToken - The CSRF token to send, or nothing to send none.
 * @returns The response.
 */
function patch(
	app: App,
	path: string,
	body: unknown,
	claim?: Claim,
	csrfToken?: string,
): Promise<Response> {
	return sendJson(app, 'PATCH', path, body, claim, csrfToken);
}

/**
 * The same request as `post`, sent as a DELETE with no body.
 *
 * @param app - The running fixture application.
 * @param path - The path to request, including the /api/v1 prefix.
 * @param claim - The identity to sign into a cookie, or nothing for an anonymous request.
 * @param csrfToken - The CSRF token to send, or nothing to send none.
 * @returns The application’s response.
 */
function del(app: App, path: string, claim?: Claim, csrfToken?: string): Promise<Response> {
	return sendJson(app, 'DELETE', path, undefined, claim, csrfToken);
}

/** The one place a signed, CSRF-carrying JSON request is built. */
function sendJson(
	app: App,
	method: 'DELETE' | 'PATCH' | 'POST' | 'PUT',
	path: string,
	body: unknown,
	claim?: Claim,
	csrfToken?: string,
): Promise<Response> {
	const config = getConfig();
	const headers: Record<string, string> = { origin: config.server.frontendUrl };
	// A bodiless DELETE sends no content type, as a browser's fetch would.
	if (body !== undefined) headers['content-type'] = 'application/json';
	if (claim) {
		headers.cookie = `${config.security.authCookieName}=${signAccessToken(claim)}`;
	}
	if (csrfToken) {
		headers['X-CSRF-Token'] = csrfToken;
	}
	return app.handle(
		new Request(`http://localhost${path}`, {
			body: JSON.stringify(body),
			headers,
			method,
		}),
	);
}
/**
 * One GET, signed in as `claim` when one is given.
 *
 * Separate from `post` rather than folded into it because a GET carries no body and no CSRF
 * token, and a helper that took both and used neither would invite a caller to pass them.
 *
 * @param app - The running fixture application.
 * @param path - The path to request, including the /api/v1 prefix.
 * @param claim - The identity to sign into a cookie, or nothing for an anonymous request.
 * @returns The application's response.
 */
function get(app: App, path: string, claim?: Claim): Promise<Response> {
	const config = getConfig();
	const headers: Record<string, string> = { origin: config.server.frontendUrl };
	if (claim) {
		headers.cookie = `${config.security.authCookieName}=${signAccessToken(claim)}`;
	}
	return app.handle(new Request(`http://localhost${path}`, { headers }));
}

/**
 * Bring up the application against a fresh temp-file database and hand back a way to tear it down.
 *
 * Rate limiting starts off because most of the gate's probes send the same request several times
 * in a row; the one probe that cares turns it back on for itself. The seed's password-change
 * requirement is cleared for the same reason: its guard would answer every probe past the
 * transform stage with a 403 for a reason that has nothing to do with ordering.
 *
 * Every boot gets ephemeral P-256 signing keys (test-auth-keys.ts), so probes sign against real
 * key material. With no options it uses the project's config and working directory, as it always
 * has. With `disposable` or `configDir` it moves into the temp root, deletes the slug-derived
 * secret environment names, boots from that config directory and turns audit off, since audit's
 * after-response writes would race teardown and nothing on a throwaway config asserts them.
 *
 * Directory setup, the slug read, config load, migration, seed and app construction all sit inside
 * one guard: a failure at any of them runs the single teardown, which closes an initialized
 * database best-effort, restores the working directory and removes the temp root, then rethrows.
 *
 * @param repoRoot - The template root, used to find the migrations directory.
 * @param options - See FixtureOptions. A relative configDir, or one that is the checkout's config/
 *   under any alias, is refused before anything is created.
 * @returns The running app, its `dispose`, and the slug and temp root the isolation checks read.
 */
async function startFixture(repoRoot: string, options: FixtureOptions = {}): Promise<Fixture> {
	if (options.configDir !== undefined && !isAbsolute(options.configDir)) {
		throw new Error(`startFixture: configDir must be absolute, got ${options.configDir}`);
	}
	if (options.configDir !== undefined) assertScratchConfigDir(repoRoot, options.configDir);
	const isolated = options.disposable === true || options.configDir !== undefined;
	const priorCwd = process.cwd();
	const tmpDir = mkdtempSync(join(tmpdir(), options.rootPrefix ?? 'spernakit-auth-ordering-'));
	const disposed = removeAtExit(tmpDir, priorCwd);
	const configDir = options.configDir ?? (isolated ? join(tmpDir, 'config') : undefined);
	let app: App;
	let slug: string;
	try {
		if (isolated) {
			process.chdir(tmpDir);
			// A derived app's cwd-bound writes land in data/, so the throwaway cwd needs one too.
			mkdirSync(join(tmpDir, 'data'), { recursive: true });
			sanitizeDisposableEnvironment(repoRoot);
		}
		slug = readSlug(repoRoot);
		initializeConfig(configDir);
		const config = getConfig();
		applyEphemeralAuthKeys(config.security);
		config.rateLimit.enabled = false;
		config.rateLimit.authEnabled = false;
		if (isolated) config.audit.enabled = false;

		const dbPath = join(tmpDir, 'test.db');
		runAutoMigrations(dbPath, join(repoRoot, 'backend', 'drizzle'));
		initializeDatabase(dbPath);
		await seedUsersIfEmpty(getDb(), getSeedUsersWithPasswords(false), SEED_ROUNDS);
		getDb().update(users).set({ requiresPasswordChange: false }).run();
		app = createApiApp();
		if (options.failAfterInit) throw new Error('forced post-init failure');
	} catch (err) {
		await teardown(priorCwd, tmpDir, options.keepFailedRoot);
		disposed();
		throw err;
	}

	async function dispose(): Promise<void> {
		const state = await teardown(priorCwd, tmpDir);
		disposed();
		if (state === 'gone') return;
		// Isolation is what an isolated boot is testing, so a root not proved gone fails it. Elsewhere
		// cleanup is not the question, so it is reported, as temp-db-app.ts reports its leftovers.
		if (isolated) throw new Error(`fixture temp root ${state} after disposal: ${tmpDir}`);
		console.warn(`[WARN] fixture temp root ${state}: ${tmpDir}`);
	}

	return { app, dispose, slug, tmpDir };
}

export { del, get, patch, post, put, seedUserId, startFixture };
export type { App, Claim, Fixture, FixtureOptions };
