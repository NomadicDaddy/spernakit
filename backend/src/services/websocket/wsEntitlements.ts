/**
 * WebSocket entitlements: what a connection may receive, decided from the user's current
 * database state rather than the role in the token it connected with.
 *
 * A token's role is fixed for its lifetime, so a user demoted from ADMIN, or one who lost SYSOP
 * or a workspace membership, would otherwise keep receiving admin-only and other workspaces'
 * events until they reconnected. Subscribe and every broadcast therefore refresh the
 * connection's identity first, and the periodic check re-authorizes each channel.
 *
 * `isAuthorizedForChannel` is the one function that decides channel access. A derived app that
 * adds its own entitlements (grants, governance roles) extends that function and nothing else.
 */
import { WS_CLOSE_AUTHORIZATION_CHANGED } from 'spernakit-shared';

import type { AuthPayload } from '../../plugins/auth.ts';
import type { TrackedConnection } from './wsConnections.ts';

import { hasMinimumRole } from '../../types/roles.ts';
import { logger } from '../../utils/logger.ts';
import { getUserAccountStatus } from '../user/userAuthQueries.ts';
import { isWorkspaceMember } from '../workspace/workspaceMemberService.ts';
import { cleanupConnection, dropChannel } from './wsConnections.ts';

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
 * Close a connection whose identity is no longer authorized and stop tracking it.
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
 * Reload a connection's identity from the database and drop any channel it may no longer hold.
 * A deleted or locked account is closed with WS_CLOSE_AUTHORIZATION_CHANGED. Otherwise the
 * connection keeps its user channel and every still-authorized channel, and its stored identity
 * takes the current role.
 * @param connId
 * @param conn
 * @returns The refreshed identity, or null when the connection was closed
 */
export function refreshConnection(connId: string, conn: TrackedConnection): AuthPayload | null {
	const status = getUserAccountStatus(conn.user.id);
	if (!status || status.isDeleted) {
		closeUnauthorized(connId, conn, 'Account deleted');
		return null;
	}
	if (status.lockedUntil && status.lockedUntil > new Date()) {
		closeUnauthorized(connId, conn, 'Account locked');
		return null;
	}

	const current: AuthPayload = { ...conn.user, role: status.role };
	conn.user = current;

	for (const channel of [...conn.channels]) {
		if (isAuthorizedForChannel(current, channel)) continue;
		dropChannel(connId, conn, channel);
		logger.debug(
			{ channel, connId, userId: current.id },
			'WebSocket: channel no longer authorized',
		);
	}
	return current;
}
