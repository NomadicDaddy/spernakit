#!/usr/bin/env bun
/**
 * Gate: an open WebSocket receives only what its user may receive now, not what the role in its
 * token allowed when it connected (remediation-20261128-websocket-entitlements-follow-current-role).
 *
 * Runs in-process against a throwaway SQLite database on already-connected clients. Broadcasts
 * deliver through each tracked connection's send, so a fake socket records exactly what it
 * received. Sections 1 to 6 below: a stale SYSOP token, a demoted ADMIN, a demoted SYSOP (at the
 * periodic check and at a broadcast), member removal (a removed SYSOP keeps the feed), the
 * unchanged periodic closes plus the 4403 broadcast close, and fail-closed delivery.
 */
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
	broadcastCrudToWorkspace,
} from '../backend/src/services/websocket/wsBroadcast.ts';
import {
	cleanupConnection,
	connectionEntries,
	getConnection,
	registerConnection,
} from '../backend/src/services/websocket/wsConnections.ts';
import { handleSubscribe } from '../backend/src/services/websocket/wsHelpers.ts';
import {
	addMember,
	bulkRemoveMembers,
	create as createWorkspace,
	removeMember,
} from '../backend/src/services/workspaceService.ts';
import { revokeAllUserTokens } from '../backend/src/utils/auth/tokenBlacklist.ts';
import { WS_CLOSE_AUTHORIZATION_CHANGED } from '../shared/src/wsCloseCodes.ts';

const repoRoot = resolve(import.meta.dir, '..');
const failures: string[] = [];
let checks = 0;
function assert(condition: boolean, message: string): void {
	checks++;
	if (!condition) failures.push(message);
}

/** What a fake socket saw: the messages sent to it and its close calls. */
interface FakeSocket {
	closes: { code: number | undefined; reason: string | undefined }[];
	messages: string[];
}

/**
 * Register a tracked connection for `user`, holding its own user channel, as handleOpen does.
 * @param closeThrows - Make the socket's close throw, as a socket in a bad state might
 */
function open(connId: string, user: AuthPayload, closeThrows = false): FakeSocket {
	const socket: FakeSocket = { closes: [], messages: [] };
	registerConnection(connId, {
		channels: new Set([`user:${user.id}`]),
		clientIp: '127.0.0.1',
		close: (code, reason) => {
			socket.closes.push({ code, reason });
			if (closeThrows) throw new Error('close failed');
		},
		send: (data) => void socket.messages.push(data),
		user,
	});
	return socket;
}

function subscribe(connId: string, channel: string): void {
	handleSubscribe(getConnection(connId), connId, channel);
}

/** Whether a connection is tracked and holds the channel. */
function holds(connId: string, channel: string): boolean {
	return getConnection(connId)?.channels.has(channel) ?? false;
}

/** Messages of `type` a socket received. */
function received(socket: FakeSocket, type: string): number {
	return socket.messages.filter((m) => (JSON.parse(m) as { type: string }).type === type).length;
}

function setRole(userId: number, role: UserRole): void {
	getDb().update(users).set({ role }).where(eq(users.id, userId)).run();
}

function lockUser(userId: number): void {
	getDb()
		.update(users)
		.set({ lockedUntil: new Date(Date.now() + 60_000) })
		.where(eq(users.id, userId))
		.run();
}

/** A periodic-check context for a tracked connection. */
function ctxFor(connId: string, userId: number): WsContext {
	return {
		connId,
		lastValidatedAt: 0,
		// Issued well before the revocation below, which the blacklist stores to the second.
		tokenIssuedAt: new Date(Date.now() - 60_000),
		userId,
	} as WsContext;
}

// A throwaway config, with the app's slug-prefixed environment overrides dropped, as the other
// WebSocket gates do, so neither the checkout's config nor the environment changes the result.
const envPrefix = `${getAppSlug(loadDefaults()).toUpperCase().replace(/-/g, '_')}_`;
for (const name of Object.keys(process.env)) {
	if (name.toUpperCase().startsWith(envPrefix)) delete process.env[name];
}
const configDir = mkdtempSync(join(tmpdir(), 'spernakit-ws-entitlements-config-'));
try {
	initializeConfig(configDir);
} finally {
	rmSync(configDir, { force: true, recursive: true });
}
getConfig().audit.enabled = false;

const tmpDir = mkdtempSync(join(tmpdir(), 'spernakit-ws-entitlements-'));
try {
	const dbPath = join(tmpDir, 'test.db');
	runAutoMigrations(dbPath, join(repoRoot, 'backend', 'drizzle'));
	initializeDatabase(dbPath);
	const seed = (id: number, role: UserRole): void => {
		getDb()
			.insert(users)
			.values({
				email: `u${id}@example.com`,
				id,
				passwordHash: 'x',
				role,
				username: `u${id}`,
			})
			.run();
	};
	const OWNER = 1;
	const ADMIN = 2;
	const SYSOP = 3;
	const MEMBER_A = 4;
	const MEMBER_B = 5;
	const MEMBER_C = 6;
	const SYSOP_MEMBER = 7;
	seed(OWNER, 'ADMIN');
	seed(ADMIN, 'ADMIN');
	seed(SYSOP, 'SYSOP');
	seed(MEMBER_A, 'VIEWER');
	seed(MEMBER_B, 'VIEWER');
	seed(MEMBER_C, 'VIEWER');
	seed(SYSOP_MEMBER, 'SYSOP');
	const ws = createWorkspace({ name: 'Entitlements', ownerId: OWNER, slug: 'entitlements' }).id;
	const channel = `workspace:${ws}`;
	addMember(ws, MEMBER_A, 'VIEWER');
	addMember(ws, MEMBER_B, 'VIEWER');
	addMember(ws, MEMBER_C, 'VIEWER');
	addMember(ws, SYSOP_MEMBER, 'VIEWER');

	// 1. The token still says SYSOP, but the database says VIEWER and the user is no member.
	setRole(SYSOP, 'VIEWER');
	open('stale-sysop', { id: SYSOP, role: 'SYSOP' });
	subscribe('stale-sysop', channel);
	assert(!holds('stale-sysop', channel), "a token's stale SYSOP role does not open a channel");
	assert(
		getConnection('stale-sysop')?.user.role === 'VIEWER',
		'subscribe stores the current role',
	);
	cleanupConnection('stale-sysop');
	setRole(SYSOP, 'SYSOP');

	// 2. An ADMIN demoted to VIEWER stops receiving admin broadcasts.
	const admin = open('admin', { id: ADMIN, role: 'ADMIN' });
	broadcastCrudToAdmins('setting-updated');
	assert(received(admin, 'setting-updated') === 1, 'an ADMIN receives admin broadcasts');
	setRole(ADMIN, 'VIEWER');
	broadcastCrudToAdmins('setting-updated');
	assert(
		received(admin, 'setting-updated') === 1,
		'an ADMIN demoted to VIEWER receives no further admin broadcast',
	);

	// 3. A SYSOP holds a non-member workspace channel until demoted. The periodic check drops it
	// on one socket and a broadcast drops it on the other; both keep the user channel.
	const sysop = open('sysop', { id: SYSOP, role: 'SYSOP' });
	const sysop2 = open('sysop-2', { id: SYSOP, role: 'SYSOP' });
	subscribe('sysop', channel);
	subscribe('sysop-2', channel);
	assert(holds('sysop', channel), 'a current SYSOP may subscribe to a non-member workspace');
	setRole(SYSOP, 'VIEWER');
	const noClose = { close: (): void => undefined };
	assert(
		revalidateConnection(noClose, ctxFor('sysop', SYSOP), true),
		'a demotion alone does not fail the periodic check',
	);
	assert(!holds('sysop', channel), 'the periodic check drops the non-member workspace channel');
	assert(holds('sysop-2', channel), 'the periodic check touches only its own connection');
	broadcastCrudToWorkspace(ws, 'workspace-updated');
	assert(!holds('sysop-2', channel), 'a broadcast drops the channel from a demoted SYSOP');
	assert(
		received(sysop, 'workspace-updated') + received(sysop2, 'workspace-updated') === 0,
		'a demoted SYSOP receives nothing from that workspace',
	);
	assert(
		holds('sysop', `user:${SYSOP}`) && holds('sysop-2', `user:${SYSOP}`),
		'a demoted SYSOP keeps the user channel',
	);

	// 4. Removing a member drops that workspace's channel from their live sockets, at once, unless
	// they are still entitled to it as a current SYSOP.
	const a = open('a', { id: MEMBER_A, role: 'VIEWER' });
	const b = open('b', { id: MEMBER_B, role: 'VIEWER' });
	const sysopMember = open('sysop-member', { id: SYSOP_MEMBER, role: 'SYSOP' });
	subscribe('a', channel);
	subscribe('b', channel);
	subscribe('sysop-member', channel);
	assert(holds('a', channel) && holds('b', channel), 'both members subscribe to the workspace');
	removeMember(ws, MEMBER_A);
	assert(!holds('a', channel), 'removeMember drops the removed member at once');
	removeMember(ws, SYSOP_MEMBER);
	assert(holds('sysop-member', channel), 'a SYSOP removed as a member keeps the channel');
	broadcastCrudToWorkspace(ws, 'file-created');
	assert(received(a, 'file-created') === 0, 'the removed member receives no workspace event');
	assert(received(b, 'file-created') === 1, 'the remaining member still receives the event');
	assert(received(sysopMember, 'file-created') === 1, 'the removed SYSOP keeps the feed');
	broadcastCrudToUser(MEMBER_A, 'dashboard-updated');
	assert(
		received(a, 'dashboard-updated') === 1,
		"the removed member's own user channel still delivers",
	);
	bulkRemoveMembers(ws, [MEMBER_B]);
	assert(!holds('b', channel), 'bulkRemoveMembers drops the removed member at once');

	// 5. The periodic check's closes are unchanged; a deleted account found at broadcast time is
	// closed with the authorization close code.
	const lastClose: { reason: string | undefined } = { reason: undefined };
	const raw = {
		close: (_c?: number, reason?: string) => void Object.assign(lastClose, { reason }),
	};
	getDb().update(users).set({ isDeleted: true }).where(eq(users.id, MEMBER_A)).run();
	assert(
		!revalidateConnection(raw, ctxFor('a', MEMBER_A), true),
		'deletion fails the periodic check',
	);
	assert(lastClose.reason === 'Account deleted', 'deletion still closes with "Account deleted"');
	lockUser(MEMBER_B);
	assert(
		!revalidateConnection(raw, ctxFor('b', MEMBER_B), true),
		'a lock fails the periodic check',
	);
	assert(lastClose.reason === 'Account locked', 'a lock still closes with "Account locked"');
	// The argument is when the revocation itself expires, so it must lie in the future.
	revokeAllUserTokens(SYSOP, new Date(Date.now() + 3_600_000));
	assert(
		!revalidateConnection(raw, ctxFor('sysop', SYSOP), true),
		'revocation fails the periodic check',
	);
	assert(lastClose.reason === 'Token revoked', 'revocation still closes with "Token revoked"');
	broadcastCrudToUser(MEMBER_A, 'dashboard-updated');
	assert(
		a.closes.at(-1)?.code === WS_CLOSE_AUTHORIZATION_CHANGED,
		'a deleted account found at broadcast is closed with the authorization close code',
	);
	assert(!getConnection('a'), 'the closed connection is no longer tracked');

	// 6. Delivery fails closed: a locked account whose socket close throws receives nothing.
	const c = open('c', { id: MEMBER_C, role: 'VIEWER' }, true);
	subscribe('c', channel);
	lockUser(MEMBER_C);
	broadcastCrudToWorkspace(ws, 'file-deleted');
	assert(c.closes.length === 1, 'a locked account found at broadcast is closed');
	assert(received(c, 'file-deleted') === 0, 'a socket whose close threw receives nothing');
	assert(!getConnection('c'), 'a socket whose close threw is no longer tracked');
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
	console.error(`websocket entitlements: ${failures.length} of ${checks} check(s) failed`);
	for (const failure of failures) console.error(`  - ${failure}`);
	process.exit(1);
}
console.log(`websocket entitlements: all ${checks} checks passed`);
