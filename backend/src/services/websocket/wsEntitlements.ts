/**
 * WebSocket entitlements: what a connection may receive, decided from the user's current
 * database state rather than the role in the token it connected with.
 *
 * A token's role is fixed for its lifetime, so a user demoted from ADMIN, or one who lost SYSOP
 * or a workspace membership, would otherwise keep receiving admin-only and other workspaces'
 * events until they reconnected. So subscribe and every send re-read the account first, and the
 * periodic check re-authorizes each tracked channel.
 *
 * Delivery fails closed: a broadcast goes only to tracked connections that pass this check at
 * send time, never through a native topic. A connection that is no longer tracked, or no longer
 * holds the channel, receives nothing, whatever state its socket is in.
 *
 * `isAuthorizedForChannel` is the one function that decides channel access. A derived app that
 * adds its own entitlements (grants, governance roles) extends that function and nothing else.
 */
import { WS_CLOSE_AUTHORIZATION_CHANGED } from 'spernakit-shared';

import type { AuthPayload } from '../../plugins/auth.ts';
import type { UserRole } from '../../types/roles.ts';
import type { TrackedConnection } from './wsConnections.ts';

import { hasMinimumRole } from '../../types/roles.ts';
import { logger } from '../../utils/logger.ts';
import { getUserAccountStatus } from '../user/userAuthQueries.ts';
import { isWorkspaceMember } from '../workspace/workspaceHelpers.ts';
import { cleanupConnection, connectionEntries } from './wsConnections.ts';

/** Valid channel patterns: user:{numeric_id} or workspace:{numeric_id}. */
export const CHANNEL_PATTERN = /^(user|workspace):(\d+)$/;

/**
 * Check whether a user, as they are now, may receive a channel. A user may hold their own user
 * channel, and a workspace channel when they are SYSOP or a current member of that workspace.
 * @param user - The identity to authorize, with its current database role
 * @param channel - A channel name
 * @returns True if the user is authorized for the channel
 */
export function isAuthorizedForChannel(user: AuthPayload, channel: string): boolean {
	const match = CHANNEL_PATTERN.exec(channel);
	if (!match) return false;

	const [, type, idStr] = match;
	const id = Number(idStr);

	if (type === 'user') {
		return id === user.id;
	}

	if (type === 'workspace') {
		if (hasMinimumRole(user.role, 'SYSOP')) return true;
		return isWorkspaceMember(id, user.id);
	}

	return false;
}

/**
 * Close a connection whose identity is no longer authorized and stop tracking it. Tracking stops
 * even when the close throws, so the connection receives nothing further either way.
 * @param connId
 * @param conn
 * @param reason - Short close reason for the client and the log
 */
function closeUnauthorized(connId: string, conn: TrackedConnection, reason: string): void {
	logger.debug(
		{ connId, reason, userId: conn.user.id },
		'WebSocket: authorization changed, closing',
	);
	try {
		conn.close(WS_CLOSE_AUTHORIZATION_CHANGED, reason);
	} catch {
		logger.warn({ connId }, 'Failed to close an unauthorized WebSocket connection');
	} finally {
		cleanupConnection(connId);
	}
}

/**
 * Stop tracking one channel on a connection, so no broadcast on it reaches the connection.
 * @param connId
 * @param conn
 * @param channel
 */
function dropChannel(connId: string, conn: TrackedConnection, channel: string): void {
	conn.channels.delete(channel);
	logger.debug(
		{ channel, connId, userId: conn.user.id },
		'WebSocket: channel no longer authorized',
	);
}

/**
 * Check one channel, treating a failed entitlement read as unknown rather than throwing. These
 * checks run inside broadcasts and member removal, after the caller's change has committed, so an
 * error here must withhold delivery without failing that caller. Only a confirmed denial drops a
 * channel: an unknown one stays tracked, which grants nothing because every send re-checks it,
 * and the next successful check either delivers or drops it.
 * @param connId
 * @param user
 * @param channel
 * @returns Whether the user may hold the channel, or null when the read failed
 */
function checkChannel(connId: string, user: AuthPayload, channel: string): boolean | null {
	try {
		return isAuthorizedForChannel(user, channel);
	} catch (err) {
		logger.warn({ channel, connId, err }, 'WebSocket: entitlement read failed, withholding');
		return null;
	}
}

/**
 * Read the connection's account once and store its current role. A deleted or locked account is
 * closed with WS_CLOSE_AUTHORIZATION_CHANGED. A failed read is logged and sends nothing this time,
 * without closing the connection or throwing to the caller.
 * @param connId
 * @param conn
 * @returns The current identity, or null when the connection was closed or the read failed
 */
export function currentIdentity(connId: string, conn: TrackedConnection): AuthPayload | null {
	let status: ReturnType<typeof getUserAccountStatus>;
	try {
		status = getUserAccountStatus(conn.user.id);
	} catch (err) {
		logger.warn({ connId, err }, 'WebSocket: account read failed, withholding');
		return null;
	}
	if (!status || status.isDeleted) {
		closeUnauthorized(connId, conn, 'Account deleted');
		return null;
	}
	if (status.lockedUntil && status.lockedUntil > new Date()) {
		closeUnauthorized(connId, conn, 'Account locked');
		return null;
	}
	conn.user = { ...conn.user, role: status.role };
	return conn.user;
}

/**
 * Whether a connection may receive one channel now. It reads the account and checks that channel
 * only, dropping it when it is no longer authorized; the connection's other channels are left to
 * their own broadcasts, subscribe and the periodic check. A failed read withholds this delivery
 * and keeps the channel, and never throws.
 * @param connId
 * @param conn
 * @param channel
 * @returns True when the connection may receive the channel
 */
export function mayReceive(connId: string, conn: TrackedConnection, channel: string): boolean {
	const identity = currentIdentity(connId, conn);
	if (!identity) return false;
	const allowed = checkChannel(connId, identity, channel);
	if (allowed === true) return true;
	if (allowed === false) dropChannel(connId, conn, channel);
	return false;
}

/**
 * Store a role the caller has just read from the database and drop every tracked channel the
 * user may no longer hold, keeping their own user channel and every still-authorized one. Used by
 * the periodic check, which has already read the account and closed a deleted or locked one. A
 * channel whose check fails to read stays pending, since its deliveries are re-checked anyway.
 * @param connId
 * @param conn
 * @param role - The user's current database role
 */
export function reauthorizeChannels(connId: string, conn: TrackedConnection, role: UserRole): void {
	conn.user = { ...conn.user, role };
	for (const channel of [...conn.channels]) {
		if (checkChannel(connId, conn.user, channel) === false) dropChannel(connId, conn, channel);
	}
}

/**
 * Re-check one channel on every live connection of a user, as when that user leaves a workspace.
 * A connection no longer authorized loses the channel at once; one still entitled another way,
 * such as a current SYSOP removed as a member, keeps it. When the check can't be read, the
 * channel stays pending and its next delivery re-checks it. It never throws, so the caller's
 * committed removal stands.
 * @param userId
 * @param channel
 */
export function reauthorizeUserChannel(userId: number, channel: string): void {
	for (const [connId, conn] of connectionEntries()) {
		if (conn.user.id === userId && conn.channels.has(channel))
			mayReceive(connId, conn, channel);
	}
}
