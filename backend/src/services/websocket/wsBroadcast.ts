import type { WsCrudEvent } from 'spernakit-shared';

import type { TrackedConnection } from './wsConnections.ts';

import { ROLE_HIERARCHY } from '../../types/roles.ts';
import { logger } from '../../utils/logger.ts';
import { setBunServer } from '../../utils/serverRef.ts';
import { cleanupConnection, connectionEntries, getConnection } from './wsConnections.ts';
import { currentIdentity, mayReceive } from './wsEntitlements.ts';

/**
 * Message types server can send to clients.
 */
interface WsOutgoingMessage {
	channel?: string;
	data?: unknown;
	type: string;
}

// Re-exported for app startup, which sets the server reference the client-IP plugin reads.
export { setBunServer };

/**
 * Send a JSON message to a specific connection via raw Bun WebSocket.
 * @param connId
 * @param message
 */
export function sendToConnection(connId: string, message: WsOutgoingMessage): void {
	const conn = getConnection(connId);
	if (!conn) return;

	try {
		conn.send(JSON.stringify(message));
	} catch {
		logger.warn({ connId }, 'Failed to send WebSocket message, cleaning up connection');
		cleanupConnection(connId);
	}
}

/**
 * Send a serialized broadcast to one connection, and stop tracking it when the send fails.
 * @param connId
 * @param conn
 * @param payload
 */
function deliver(connId: string, conn: TrackedConnection, payload: string): void {
	try {
		conn.send(payload);
	} catch {
		logger.warn({ connId }, 'Failed to broadcast to a WebSocket connection, cleaning up');
		cleanupConnection(connId);
	}
}

/**
 * Broadcast a message only to connections whose user is ADMIN+ now.
 * Each connection's account is read first, so a user demoted since they connected receives
 * nothing, and a deleted or locked account is closed instead. Only the role is checked here.
 * @param message
 */
function broadcastToAdmins(message: WsOutgoingMessage): void {
	const payload = JSON.stringify(message);
	const adminLevel = ROLE_HIERARCHY.ADMIN;

	for (const [connId, conn] of connectionEntries()) {
		const current = currentIdentity(connId, conn);
		if (!current) continue;
		const userLevel = ROLE_HIERARCHY[current.role] ?? 0;
		if (userLevel < adminLevel) continue;
		deliver(connId, conn, payload);
	}
}

/**
 * Send a message to all connections for a specific user.
 * @param userId
 * @param message
 */
export function broadcastToUser(userId: number, message: WsOutgoingMessage): void {
	const channel = `user:${userId}`;
	broadcastToChannel(channel, message);
}

/**
 * Send a message to every tracked connection holding a channel that may receive it now.
 * Delivery goes through the tracked set and the entitlement check, not a native topic, so it
 * fails closed: a connection no longer tracked, or no longer authorized for this channel (a
 * removed member, a demoted SYSOP), receives nothing and loses the channel.
 * @param channel
 * @param message
 */
function broadcastToChannel(channel: string, message: WsOutgoingMessage): void {
	const payload = JSON.stringify({ ...message, channel });
	for (const [connId, conn] of connectionEntries()) {
		if (conn.channels.has(channel) && mayReceive(connId, conn, channel)) {
			deliver(connId, conn, payload);
		}
	}
}

/**
 * Broadcast a CRUD event to a specific user's channel.
 *
 * Used when the modified resource is user-scoped (e.g., dashboards).
 *
 * @param userId - Target user to notify
 * @param event - Canonical CRUD event from WS_CRUD_EVENTS (shared with frontend)
 * @param data - Optional payload (typically the resource ID)
 */
export function broadcastCrudToUser(
	userId: number,
	event: WsCrudEvent,
	data?: Record<string, unknown>,
): void {
	broadcastToUser(userId, {
		data: data ?? {},
		type: event,
	});
}

/**
 * Broadcast a CRUD event to all members of a workspace channel.
 *
 * Used when the modified resource is workspace-scoped (e.g., files, workspace members).
 * Requires clients to be subscribed to the `workspace:{id}` channel.
 *
 * @param workspaceId - Target workspace channel
 * @param event - Canonical CRUD event from WS_CRUD_EVENTS (shared with frontend)
 * @param data - Optional payload (typically the resource ID)
 */
export function broadcastCrudToWorkspace(
	workspaceId: number,
	event: WsCrudEvent,
	data?: Record<string, unknown>,
): void {
	broadcastToChannel(`workspace:${workspaceId}`, {
		data: data ?? {},
		type: event,
	});
}

/**
 * Broadcast a CRUD event to all admin-level users.
 *
 * Used when the modified resource is globally visible to admins
 * (e.g., user management, settings, health alerts).
 *
 * @param event - Canonical CRUD event from WS_CRUD_EVENTS (shared with frontend)
 * @param data - Optional payload (typically the resource ID)
 */
export function broadcastCrudToAdmins(event: WsCrudEvent, data?: Record<string, unknown>): void {
	broadcastToAdmins({
		data: data ?? {},
		type: event,
	});
}

/** Dashboard update data structure for WebSocket broadcast. */
interface DashboardUpdateData {
	auditEvents: number;
	metrics: {
		activeConnections: number;
		cpuUsage: null | number;
		memoryUsage: number;
		requestCount: number;
	};
	systemHealth: string;
	totalUsers: number;
	unreadNotifications?: number;
}

/**
 * Broadcast a dashboard update to ADMIN+ users only.
 * Dashboard data contains system metrics that should only be visible to admins.
 * @param data
 */
export function broadcastDashboardUpdate(data: DashboardUpdateData): void {
	broadcastToAdmins({
		data,
		type: 'dashboard-update',
	});
}
