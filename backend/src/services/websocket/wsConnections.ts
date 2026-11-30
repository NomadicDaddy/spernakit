/**
 * Tracked WebSocket connections: the registry every other websocket module reads.
 *
 * Kept apart from broadcasting and entitlement checks so that both can use it without importing
 * each other, and so a workspace service can drop a removed member's live subscriptions without
 * pulling in the broadcast or message code.
 */
import type { AuthPayload } from '../../plugins/auth.ts';

import { logger } from '../../utils/logger.ts';

/**
 * A tracked WebSocket connection with user context. `user` holds the identity the connection
 * was last authorized with, refreshed from the database before each subscribe and broadcast.
 */
export interface TrackedConnection {
	channels: Set<string>;
	clientIp: string;
	close: (code?: number, reason?: string) => void;
	send: (data: string) => void;
	unsubscribe: (channel: string) => void;
	user: AuthPayload;
}

/** All active connections keyed by a unique connection ID. */
const connections = new Map<string, TrackedConnection>();

/** Per-connection message timestamps for rate limiting. */
export const connectionMessageTimestamps = new Map<string, number[]>();

/**
 * Register a tracked connection for broadcasting.
 * @param connId
 * @param connection
 */
export function registerConnection(connId: string, connection: TrackedConnection): void {
	connections.set(connId, connection);
}

/**
 * Get a connection by ID.
 * @param connId
 * @returns The tracked connection, or undefined if not found
 */
export function getConnection(connId: string): TrackedConnection | undefined {
	return connections.get(connId);
}

/**
 * A snapshot of every tracked connection, safe to iterate while connections are removed.
 * @returns [connId, connection] pairs
 */
export function connectionEntries(): [string, TrackedConnection][] {
	return Array.from(connections.entries());
}

/**
 * Clean up all subscriptions for a connection.
 * @param connId
 */
export function cleanupConnection(connId: string): void {
	const conn = connections.get(connId);
	if (!conn) return;

	connections.delete(connId);
	connectionMessageTimestamps.delete(connId);
}

/**
 * Unsubscribe one connection from a channel and stop tracking that channel on it. A failed
 * unsubscribe is logged and the channel is still dropped from the tracked set.
 * @param connId
 * @param conn
 * @param channel
 */
export function dropChannel(connId: string, conn: TrackedConnection, channel: string): void {
	try {
		conn.unsubscribe(channel);
	} catch {
		logger.warn({ channel, connId }, 'Failed to unsubscribe a WebSocket connection');
	}
	conn.channels.delete(channel);
}

/**
 * Drop one channel from every live connection of a user, as when that user leaves a workspace.
 * The user's own `user:{id}` channel and other channels are untouched.
 * @param userId
 * @param channel
 * @returns How many connections were unsubscribed
 */
export function unsubscribeUserFromChannel(userId: number, channel: string): number {
	let removed = 0;
	for (const [connId, conn] of connectionEntries()) {
		if (conn.user.id !== userId || !conn.channels.has(channel)) continue;
		dropChannel(connId, conn, channel);
		removed++;
	}
	return removed;
}

/**
 * Get the count of active WebSocket connections.
 * @returns Number of active connections
 */
export function getConnectionCount(): number {
	return connections.size;
}

/**
 * Count active connections grouped by user ID.
 * Used by rate-limit reconciliation to detect counter drift.
 * @returns Map of userId to connection count
 */
export function getConnectionCountsByUser(): Map<number, number> {
	const counts = new Map<number, number>();
	for (const conn of connections.values()) {
		counts.set(conn.user.id, (counts.get(conn.user.id) ?? 0) + 1);
	}
	return counts;
}

/**
 * Count active connections grouped by client IP.
 * Used by rate limiting to derive per-IP counts from live connections,
 * preventing counter drift when connections abort between upgrade and open.
 * @returns Map of client IP to connection count
 */
export function getConnectionCountsByIp(): Map<string, number> {
	const counts = new Map<string, number>();
	for (const conn of connections.values()) {
		counts.set(conn.clientIp, (counts.get(conn.clientIp) ?? 0) + 1);
	}
	return counts;
}

/**
 * Close all active WebSocket connections and clear the tracking maps.
 * Used during graceful shutdown to notify clients before the server stops.
 */
export function closeAllConnections(): void {
	for (const [connId, conn] of connectionEntries()) {
		try {
			conn.close();
		} catch {
			logger.warn({ connId }, 'Failed to close WebSocket connection during shutdown');
		}
	}
	connections.clear();
	connectionMessageTimestamps.clear();
}
