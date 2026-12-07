#!/usr/bin/env bun
/**
 * Gate: every WebSocket delivery checks the token the connection was opened with, not only the
 * periodic revalidation (Roger #88102, Steward #88105; the gap quorumail closed in 4955e3d).
 *
 * Runs in-process against a throwaway SQLite database on already-connected clients, whose fake
 * sockets record what they receive and how they are closed. Between two revalidations:
 * 1. A valid token still receives its user and admin broadcasts.
 * 2. An expired token receives nothing and is closed with 1008, the code revalidation uses, so a
 *    client that is still signed in reconnects with its refreshed cookie.
 * 3. A token revoked on its own (on a user and an admin broadcast), or by a user-wide revocation
 *    issued after it, receives nothing and is closed with WS_CLOSE_AUTHORIZATION_CHANGED, which
 *    stops the client reconnecting.
 * 4. An unreadable revocation list withholds delivery without closing, and delivery resumes.
 * 5. Revalidation closes deleted, locked and revoked identities with the same code, and expiry
 *    with 1008.
 */
import { Database } from 'bun:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import type { AuthPayload } from '../backend/src/plugins/auth.ts';
import type { WsContext } from '../backend/src/routes/ws/wsAuth.ts';
import type { UserRole } from '../backend/src/types/roles.ts';

import { getConfig, initializeConfig } from '../backend/src/config/configLoader.ts';
import { getAppSlug, loadDefaults } from '../backend/src/config/configUtils.ts';
import { runAutoMigrations } from '../backend/src/db/autoMigrate.ts';
import { closeDatabase, eq, getDb, initializeDatabase } from '../backend/src/db/index.ts';
import { users } from '../backend/src/db/schema/users.ts';
import { revalidateConnection } from '../backend/src/routes/ws/wsRevalidation.ts';
import {
	broadcastCrudToAdmins,
	broadcastCrudToUser,
} from '../backend/src/services/websocket/wsBroadcast.ts';
import {
	cleanupConnection,
	connectionEntries,
	getConnection,
	registerConnection,
	type TrackedConnection,
} from '../backend/src/services/websocket/wsConnections.ts';
import { handleSubscribe } from '../backend/src/services/websocket/wsHelpers.ts';
import {
	hashToken,
	revokeAccessToken,
	revokeAllUserTokens,
} from '../backend/src/utils/auth/tokenBlacklist.ts';
import { WS_CLOSE_AUTHORIZATION_CHANGED } from '../shared/src/wsCloseCodes.ts';

const repoRoot = resolve(import.meta.dir, '..');
const failures: string[] = [];
let checks = 0;
function assert(condition: boolean, message: string): void {
	checks++;
	if (!condition) failures.push(message);
}

const HOUR = 3_600_000;
const TOKEN_EXPIRED_CLOSE = 1008;

/** What a fake socket saw: the messages sent to it and its close calls. */
interface FakeSocket {
	closes: { code: number | undefined; reason: string | undefined }[];
	messages: string[];
}

type TokenState = Pick<TrackedConnection, 'accessTokenHash' | 'tokenExpiresAt' | 'tokenIssuedAt'>;

/** Register a tracked connection holding its own user channel, as handleOpen does. */
function open(connId: string, user: AuthPayload, token: TokenState): FakeSocket {
	const socket: FakeSocket = { closes: [], messages: [] };
	registerConnection(connId, {
		...token,
		channels: new Set([`user:${user.id}`]),
		clientIp: '127.0.0.1',
		close: (code, reason) => void socket.closes.push({ code, reason }),
		send: (data) => void socket.messages.push(data),
		user,
	});
	return socket;
}

/** A token that is valid now: unexpired, unrevoked, issued just now. */
function validToken(raw: string): TokenState {
	return {
		accessTokenHash: hashToken(raw),
		tokenExpiresAt: Date.now() + HOUR,
		tokenIssuedAt: new Date(),
	};
}

/** Messages of `type` a socket received. */
function received(socket: FakeSocket, type: string): number {
	return socket.messages.filter((m) => (JSON.parse(m) as { type: string }).type === type).length;
}

/** The socket received nothing, was closed once with `code` and `reason`, and is untracked. */
function assertRefused(
	socket: FakeSocket,
	connId: string,
	expected: { code: number; reason: string },
	what: string,
): void {
	const close = socket.closes.at(-1);
	assert(socket.messages.length === 0, `${what}: nothing is delivered`);
	assert(
		close?.code === expected.code && close.reason === expected.reason,
		`${what}: closed with ${expected.code} "${expected.reason}" (got ${String(close?.code)} "${String(close?.reason)}")`,
	);
	assert(getConnection(connId) === undefined, `${what}: the connection is no longer tracked`);
}

function updateUser(userId: number, change: { isDeleted?: true; lockedUntil?: Date }): void {
	getDb().update(users).set(change).where(eq(users.id, userId)).run();
}

/** Run revalidation once on a context and check the close it made. */
function assertRevalidationClose(
	ctx: Partial<WsContext>,
	expected: { code: number; reason: string },
	what: string,
): void {
	const seen: { code?: number; reason?: string } = {};
	const raw = {
		close: (code?: number, reason?: string) => void Object.assign(seen, { code, reason }),
	};
	revalidateConnection(raw, { lastValidatedAt: 0, ...ctx } as WsContext, true);
	assert(seen.code === expected.code && seen.reason === expected.reason, what);
}

// A throwaway config with the app's slug-prefixed environment overrides dropped, as the other
// WebSocket gates do, so neither the checkout's config nor the environment changes the result.
const envPrefix = `${getAppSlug(loadDefaults()).toUpperCase().replace(/-/g, '_')}_`;
for (const name of Object.keys(process.env)) {
	if (name.toUpperCase().startsWith(envPrefix)) delete process.env[name];
}
const configDir = mkdtempSync(join(tmpdir(), 'spernakit-ws-delivery-token-config-'));
try {
	initializeConfig(configDir);
} finally {
	rmSync(configDir, { force: true, recursive: true });
}
getConfig().audit.enabled = false;

const tmpDir = mkdtempSync(join(tmpdir(), 'spernakit-ws-delivery-token-'));
try {
	const dbPath = join(tmpDir, 'test.db');
	runAutoMigrations(dbPath, join(repoRoot, 'backend', 'drizzle'));
	initializeDatabase(dbPath);
	const roles: UserRole[] = ['ADMIN', 'VIEWER', 'VIEWER', 'VIEWER', 'ADMIN', 'VIEWER', 'VIEWER'];
	for (const [index, role] of roles.entries()) {
		const name = `u${index + 1}`;
		const user = { email: `${name}@example.com`, id: index + 1, passwordHash: 'x', role };
		getDb()
			.insert(users)
			.values({ ...user, username: name })
			.run();
	}
	const [ADMIN, VALID, EXPIRED, OWN_REVOKED, ADMIN_REVOKED, USER_WIDE, UNREADABLE] = [
		1, 2, 3, 4, 5, 6, 7,
	];
	const revoked = { code: WS_CLOSE_AUTHORIZATION_CHANGED, reason: 'Token revoked' };
	const expiredClose = { code: TOKEN_EXPIRED_CLOSE, reason: 'Token expired' };

	// 1. A valid token receives its user and admin broadcasts.
	const admin = open('admin', { id: ADMIN, role: 'ADMIN' }, validToken('admin-token'));
	const valid = open('valid', { id: VALID, role: 'VIEWER' }, validToken('valid-token'));
	broadcastCrudToUser(VALID, 'dashboard-updated');
	broadcastCrudToAdmins('setting-updated');
	assert(received(valid, 'dashboard-updated') === 1, 'a valid token receives its user channel');
	assert(received(admin, 'setting-updated') === 1, 'a valid ADMIN token receives admin events');

	// 2. An expired token receives nothing and closes with 1008, on broadcast and on subscribe.
	const expired = open(
		'expired',
		{ id: EXPIRED, role: 'VIEWER' },
		{ ...validToken('expired-token'), tokenExpiresAt: Date.now() - 1_000 },
	);
	broadcastCrudToUser(EXPIRED, 'dashboard-updated');
	assertRefused(expired, 'expired', expiredClose, 'an expired token at broadcast');
	const expiredSub = open(
		'expired-sub',
		{ id: EXPIRED, role: 'VIEWER' },
		{ ...validToken('expired-sub-token'), tokenExpiresAt: Date.now() - 1_000 },
	);
	handleSubscribe(getConnection('expired-sub'), 'expired-sub', `user:${EXPIRED}`);
	assertRefused(expiredSub, 'expired-sub', expiredClose, 'an expired token at subscribe');

	// 3. A token revoked on its own: user and admin broadcasts both refuse it with 4403.
	revokeAccessToken('own-revoked-token', Date.now() + HOUR, OWN_REVOKED);
	const ownRevoked = open(
		'own-revoked',
		{ id: OWN_REVOKED, role: 'VIEWER' },
		validToken('own-revoked-token'),
	);
	broadcastCrudToUser(OWN_REVOKED, 'dashboard-updated');
	assertRefused(ownRevoked, 'own-revoked', revoked, 'a revoked token at a user broadcast');
	revokeAccessToken('admin-revoked-token', Date.now() + HOUR, ADMIN_REVOKED);
	const adminRevoked = open(
		'admin-revoked',
		{ id: ADMIN_REVOKED, role: 'ADMIN' },
		validToken('admin-revoked-token'),
	);
	broadcastCrudToAdmins('setting-updated');
	assertRefused(
		adminRevoked,
		'admin-revoked',
		revoked,
		'a revoked ADMIN token at an admin broadcast',
	);
	assert(received(admin, 'setting-updated') === 2, 'the valid ADMIN still receives it');

	// A user-wide revocation issued after the token was (the list stores it to the second).
	const userWide = open(
		'user-wide',
		{ id: USER_WIDE, role: 'VIEWER' },
		{
			...validToken('user-wide-token'),
			tokenIssuedAt: new Date(Date.now() - 60_000),
		},
	);
	revokeAllUserTokens(USER_WIDE, new Date(Date.now() + HOUR));
	broadcastCrudToUser(USER_WIDE, 'dashboard-updated');
	assertRefused(userWide, 'user-wide', revoked, 'a user-wide revocation at broadcast');
	broadcastCrudToUser(VALID, 'dashboard-updated');
	assert(received(valid, 'dashboard-updated') === 2, 'other users keep receiving');

	// 4. An unreadable revocation list withholds delivery but closes nothing.
	const unreadable = open(
		'unreadable',
		{ id: UNREADABLE, role: 'VIEWER' },
		validToken('unreadable-token'),
	);
	const sqlite = new Database(dbPath);
	sqlite.run('ALTER TABLE token_blacklist RENAME TO hidden_blacklist');
	broadcastCrudToUser(UNREADABLE, 'dashboard-updated');
	sqlite.run('ALTER TABLE hidden_blacklist RENAME TO token_blacklist');
	sqlite.close();
	assert(
		received(unreadable, 'dashboard-updated') === 0,
		'an unreadable list withholds delivery',
	);
	assert(
		unreadable.closes.length === 0 && getConnection('unreadable') !== undefined,
		'and closes nothing',
	);
	broadcastCrudToUser(UNREADABLE, 'dashboard-updated');
	assert(received(unreadable, 'dashboard-updated') === 1, 'delivery resumes once the list reads');

	// 5. Revalidation: deleted, locked and revoked close with 4403, expiry with 1008.
	const issued = { tokenIssuedAt: new Date(Date.now() - 60_000) };
	const past = { tokenExpiresAt: Date.now() - 1_000, userId: VALID };
	assertRevalidationClose(past, expiredClose, 'revalidation closes expiry with 1008');
	const changed = (reason: string) => ({ code: WS_CLOSE_AUTHORIZATION_CHANGED, reason });
	updateUser(EXPIRED, { isDeleted: true });
	const deleted = { ...issued, userId: EXPIRED };
	assertRevalidationClose(deleted, changed('Account deleted'), 'deleted: revalidation 4403');
	updateUser(OWN_REVOKED, { lockedUntil: new Date(Date.now() + HOUR) });
	const locked = { ...issued, userId: OWN_REVOKED };
	assertRevalidationClose(locked, changed('Account locked'), 'locked: revalidation 4403');
	const wide = { ...issued, userId: USER_WIDE };
	assertRevalidationClose(wide, revoked, 'revoked: revalidation closes with 4403');
	const own = { accessTokenHash: hashToken('own-revoked-token'), userId: VALID };
	assertRevalidationClose(own, revoked, 'own token revoked: revalidation closes with 4403');
} finally {
	for (const [connId] of connectionEntries()) cleanupConnection(connId);
	await closeDatabase();
	try {
		rmSync(tmpDir, { force: true, recursive: true });
	} catch {
		// Windows may briefly hold the WAL file handle; temp cleanup is best-effort.
	}
}

if (failures.length > 0) {
	console.error(`websocket delivery token: ${failures.length} of ${checks} check(s) failed`);
	for (const failure of failures) console.error(`  - ${failure}`);
	process.exit(1);
}
console.log(`websocket delivery token: all ${checks} checks passed`);
