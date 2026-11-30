#!/usr/bin/env bun
/**
 * Gate: an open WebSocket receives only what its user may receive now, not what the role in its
 * token allowed when it connected (remediation-20261128-websocket-entitlements-follow-current-role).
 *
 * The defect: subscribe, the SYSOP bypass and broadcastToAdmins read the token's role, channel
 * broadcasts published without re-checking subscribers, and the periodic check looked only at the
 * account and its tokens. So a user demoted from ADMIN, or one who lost SYSOP or a membership,
 * kept receiving admin-only and other workspaces' events until they reconnected.
 *
 * Runs in-process against a throwaway temp-file SQLite database, with tracked connections and a
 * fake Bun publisher standing in for sockets, on already-connected clients. It checks:
 *  1. a token that still says SYSOP cannot subscribe to a workspace the user is not in;
 *  2. an ADMIN demoted to VIEWER stops receiving admin broadcasts;
 *  3. a demoted SYSOP loses a non-member workspace channel and keeps the user channel;
 *  4. a removed member stops receiving that workspace's events (removeMember and
 *     bulkRemoveMembers), while another member and the removed user's own channel still do;
 *  5. deletion, lock and revocation still close the socket on the periodic check, and a deleted
 *     account found at broadcast time is closed with the authorization close code.
 */
import type { Server } from 'bun';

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
	setBunServer,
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

/** What a fake socket saw: its Bun topics, the messages delivered to it and its close calls. */
interface FakeSocket {
	closes: { code: number | undefined; reason: string | undefined }[];
	messages: string[];
	topics: Set<string>;
}
const sockets = new Map<string, FakeSocket>();

/** Register a tracked connection for `user`, already subscribed to its own user channel. */
function open(connId: string, user: AuthPayload): FakeSocket {
	const socket: FakeSocket = { closes: [], messages: [], topics: new Set([`user:${user.id}`]) };
	sockets.set(connId, socket);
	registerConnection(connId, {
		channels: new Set([`user:${user.id}`]),
		clientIp: '127.0.0.1',
		close: (code, reason) => void socket.closes.push({ code, reason }),
		send: (data) => void socket.messages.push(data),
		unsubscribe: (channel) => void socket.topics.delete(channel),
		user,
	});
	return socket;
}

function subscribe(connId: string, channel: string): void {
	const socket = sockets.get(connId);
	handleSubscribe(
		{ subscribe: (topic) => socket?.topics.add(topic) },
		getConnection(connId),
		connId,
		channel,
	);
}

/** Messages of `type` a socket received since its last reset. */
function received(socket: FakeSocket, type: string): number {
	return socket.messages.filter((m) => (JSON.parse(m) as { type: string }).type === type).length;
}

function setRole(userId: number, role: UserRole): void {
	getDb().update(users).set({ role }).where(eq(users.id, userId)).run();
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

// The fake publisher delivers to every socket subscribed to the topic, as Bun's does.
setBunServer({
	publish(topic: string, data: string) {
		let delivered = 0;
		for (const socket of sockets.values()) {
			if (!socket.topics.has(topic)) continue;
			socket.messages.push(data);
			delivered++;
		}
		return delivered;
	},
} as unknown as Server<unknown>);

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
	seed(OWNER, 'ADMIN');
	seed(ADMIN, 'ADMIN');
	seed(SYSOP, 'SYSOP');
	seed(MEMBER_A, 'VIEWER');
	seed(MEMBER_B, 'VIEWER');
	const ws = createWorkspace({ name: 'Entitlements', ownerId: OWNER, slug: 'entitlements' }).id;
	const channel = `workspace:${ws}`;
	addMember(ws, MEMBER_A, 'VIEWER');
	addMember(ws, MEMBER_B, 'VIEWER');

	// 1. The token still says SYSOP, but the database says VIEWER and the user is no member.
	setRole(SYSOP, 'VIEWER');
	const staleSysop = open('stale-sysop', { id: SYSOP, role: 'SYSOP' });
	subscribe('stale-sysop', channel);
	assert(
		!staleSysop.topics.has(channel),
		"a token's stale SYSOP role does not open a workspace channel",
	);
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

	// 3. A SYSOP holds a non-member workspace channel until demoted, and keeps the user channel.
	const sysop = open('sysop', { id: SYSOP, role: 'SYSOP' });
	subscribe('sysop', channel);
	assert(sysop.topics.has(channel), 'a current SYSOP may subscribe to a non-member workspace');
	setRole(SYSOP, 'VIEWER');
	broadcastCrudToWorkspace(ws, 'workspace-updated');
	assert(
		!sysop.topics.has(channel),
		'a demoted SYSOP is unsubscribed from the non-member workspace',
	);
	assert(
		received(sysop, 'workspace-updated') === 0,
		'a demoted SYSOP receives nothing from that workspace',
	);
	assert(sysop.topics.has(`user:${SYSOP}`), 'a demoted SYSOP keeps the user channel');

	// 4. Removing a member drops that workspace's channel from their live sockets, at once.
	const a = open('a', { id: MEMBER_A, role: 'VIEWER' });
	const b = open('b', { id: MEMBER_B, role: 'VIEWER' });
	subscribe('a', channel);
	subscribe('b', channel);
	assert(
		a.topics.has(channel) && b.topics.has(channel),
		'both members subscribe to the workspace',
	);
	removeMember(ws, MEMBER_A);
	assert(!a.topics.has(channel), 'removeMember unsubscribes the removed member at once');
	broadcastCrudToWorkspace(ws, 'file-created');
	assert(
		received(a, 'file-created') === 0,
		'the removed member receives no further workspace event',
	);
	assert(
		received(b, 'file-created') === 1,
		'the remaining member still receives workspace events',
	);
	broadcastCrudToUser(MEMBER_A, 'dashboard-updated');
	assert(
		received(a, 'dashboard-updated') === 1,
		"the removed member's own user channel still delivers",
	);
	bulkRemoveMembers(ws, [MEMBER_B]);
	assert(!b.topics.has(channel), 'bulkRemoveMembers unsubscribes the removed member at once');

	// 5. The periodic check's closes are unchanged; a deleted account found at broadcast time is
	// closed with the authorization close code.
	const ctxFor = (connId: string, userId: number): WsContext =>
		({
			connId,
			lastValidatedAt: 0,
			// Issued well before the revocation below, which the blacklist stores to the second.
			tokenIssuedAt: new Date(Date.now() - 60_000),
			userId,
		}) as WsContext;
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
	getDb()
		.update(users)
		.set({ lockedUntil: new Date(Date.now() + 60_000) })
		.where(eq(users.id, MEMBER_B))
		.run();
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
