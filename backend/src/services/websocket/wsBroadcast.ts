import type { WsCrudEvent } from 'spernakit-shared';

import { ROLE_HIERARCHY } from '../../types/roles.ts';
import { logger } from '../../utils/logger.ts';
import { getBunServer, setBunServer } from '../../utils/serverRef.ts';
import { cleanupConnection, connectionEntries, getConnection } from './wsConnections.ts';
import { refreshConnection } from './wsEntitlements.ts';

/**
 * Message types server can send to clients.
 */
interface WsOutgoingMessage {
	channel?: string;
	data?: unknown;
	type: string;
}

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
 * Broadcast a message only to connections whose user is ADMIN+ now.
 * Each connection's role is refreshed from the database first, so a user demoted since they
 * connected receives nothing, and a deleted or locked account is closed instead.
 * @param message
 */
function broadcastToAdmins(message: WsOutgoingMessage): void {
	const payload = JSON.stringify(message);
	const adminLevel = ROLE_HIERARCHY.ADMIN;

	for (const [connId, conn] of connectionEntries()) {
		const current = refreshConnection(connId, conn);
		if (!current) continue;
		const userLevel = ROLE_HIERARCHY[current.role] ?? 0;
		if (userLevel < adminLevel) continue;

		try {
			conn.send(payload);
		} catch {
			logger.warn({ connId }, 'Failed to broadcast to admin, cleaning up connection');
			cleanupConnection(connId);
		}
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
 * Send a message to all connections subscribed to a specific channel.
 * Uses Bun's native topic-based pub/sub via server.publish(). Before publishing, every connection
 * holding the channel is refreshed, which unsubscribes those no longer authorized for it, so a
 * removed member or demoted SYSOP is off the topic when the message goes out.
 * @param channel
 * @param message
 */
function broadcastToChannel(channel: string, message: WsOutgoingMessage): void {
	const server = getBunServer();
	if (!server) {
		logger.warn('Cannot broadcast: Bun server reference not set');
		return;
	}

	for (const [connId, conn] of connectionEntries()) {
		if (conn.channels.has(channel)) refreshConnection(connId, conn);
	}

	const payload = JSON.stringify({ ...message, channel });
	server.publish(channel, payload);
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
		cpuUsage: number;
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
