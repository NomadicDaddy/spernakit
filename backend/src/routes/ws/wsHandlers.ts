import { getConfig } from '../../config/configLoader.ts';
import { HTTP_STATUS } from '../../constants/httpStatus.ts';
import {
	cleanupConnection,
	getConnection,
	handleSubscribe,
	handleUnsubscribe,
	nextConnectionId,
	preprocessMessage,
	registerConnection,
	type TrackedConnection,
	WS_MESSAGE_TYPES,
} from '../../services/websocketService.ts';
import { getClientIp } from '../../utils/clientIp.ts';
import { logger } from '../../utils/logger.ts';
import { isOriginAllowed } from '../../utils/originValidation.ts';
import { checkConnectionLimits } from './rate-limit.ts';
import {
	authenticateFromCookies,
	getWsContext,
	WS_REVALIDATION_INTERVAL_MS,
	WS_REVALIDATION_JITTER_MS,
} from './wsAuth.ts';
import { extractTokenState, revalidateConnection } from './wsRevalidation.ts';

/** Handle WebSocket connection close: clean up tracking. */
function handleClose(ws: { data: unknown }): void {
	const wsContext = getWsContext(ws);
	const { connId, revalTimer } = wsContext;
	if (revalTimer) {
		clearInterval(revalTimer);
		delete wsContext.revalTimer;
	}
	if (connId) {
		const conn = getConnection(connId);
		if (conn) {
			logger.debug({ connId, userId: conn.user.id }, 'WebSocket connection closed');
		}
		cleanupConnection(connId);
	}
}

/** Handle incoming WebSocket message: re-validate auth, route ping/subscribe/unsubscribe. */
function handleMessage(
	ws: {
		close: (code?: number, reason?: string) => void;
		data: unknown;
		send: (data: string) => void;
	},
	rawMessage: string,
): void {
	const ctx = getWsContext(ws);
	const { connId } = ctx;
	if (!connId) return;

	if (!revalidateConnection(ws, ctx)) return;

	const msg = preprocessMessage(connId, rawMessage);
	if (!msg) return;

	const conn = getConnection(connId);

	switch (msg.type) {
		case WS_MESSAGE_TYPES.ping:
			ws.send(JSON.stringify({ type: 'pong' }));
			break;
		case WS_MESSAGE_TYPES.subscribe:
			handleSubscribe(conn, connId, msg.channel);
			break;
		case WS_MESSAGE_TYPES.unsubscribe:
			handleUnsubscribe(conn, connId, msg.channel);
			break;
	}
}

/** Handle WebSocket connection open: register, track the user's own channel. */
function handleOpen(ws: {
	data: unknown;
	raw: { close: (code?: number, reason?: string) => void; send: (data: string) => void };
	send: (data: string) => void;
}): void {
	const wsContext = getWsContext(ws);
	const { wsUser: user } = wsContext;
	if (!user) {
		ws.raw.close();
		return;
	}

	const connId = nextConnectionId();
	wsContext.connId = connId;
	wsContext.userId = user.id;

	const rawWs = ws.raw;
	const tracked: TrackedConnection = {
		// The token state goes with the connection so every delivery re-checks it (Roger #88044).
		...(wsContext.accessTokenHash ? { accessTokenHash: wsContext.accessTokenHash } : {}),
		channels: new Set<string>(),
		clientIp: wsContext.clientIp ?? '',
		close: (code, reason) => rawWs.close(code, reason),
		send: (str: string) => {
			rawWs.send(str);
		},
		...(wsContext.tokenExpiresAt ? { tokenExpiresAt: wsContext.tokenExpiresAt } : {}),
		...(wsContext.tokenIssuedAt ? { tokenIssuedAt: wsContext.tokenIssuedAt } : {}),
		user,
	};

	registerConnection(connId, tracked);

	// Arm periodic revalidation so idle connections still re-verify JWT/user state on the
	// framework cadence. Jitter spreads timer fires across connections to avoid a thundering
	// herd (all connections would otherwise align on the 2-minute grid when started at boot).
	// Jitter is SUBTRACTED from the base interval, and the timer always runs the full check
	// (force), so a recent message-driven check can't throttle a tick. The scheduled gap between
	// full checks is then at most WS_REVALIDATION_INTERVAL_MS (2 minutes), the configured ceiling;
	// a delayed event loop can still run a tick late. Only checks on incoming messages are
	// throttled. See ASSERT-042.
	const revalTimer = setInterval(
		() => {
			const stillValid = revalidateConnection(
				{ close: (code, reason) => rawWs.close(code, reason) },
				wsContext,
				true,
			);
			if (!stillValid) {
				clearInterval(revalTimer);
				delete wsContext.revalTimer;
			}
		},
		WS_REVALIDATION_INTERVAL_MS - Math.floor(Math.random() * WS_REVALIDATION_JITTER_MS),
	);
	wsContext.revalTimer = revalTimer;

	// Track the user's own channel; broadcasts deliver only to tracked connections holding it.
	const userChannel = `user:${user.id}`;
	tracked.channels.add(userChannel);

	logger.debug({ connId, userId: user.id }, 'WebSocket connection established');

	// Send welcome message
	ws.send(
		JSON.stringify({
			data: {
				channels: [userChannel],
				userId: user.id,
			},
			type: 'connected',
		}),
	);
}

/**
 * Handle WebSocket upgrade: validate origin, authenticate, check limits.
 * Returns WsContext data on success or error string on failure.
 */
function handleUpgrade({
	request,
	set,
}: {
	request: Request;
	set: { status?: number | string };
}): Record<string, unknown> | string {
	const config = getConfig();

	// Validate Origin header for CSRF protection
	const origin = request.headers.get('origin');
	if (!isOriginAllowed(origin, config)) {
		logger.debug({ origin }, 'WebSocket upgrade rejected: origin not allowed');
		set.status = HTTP_STATUS.FORBIDDEN;
		return 'Forbidden';
	}

	// Authenticate user
	const user = authenticateFromCookies(request.headers.get('cookie'));
	if (!user) {
		logger.debug('WebSocket upgrade rejected: not authenticated');
		set.status = HTTP_STATUS.UNAUTHORIZED;
		return 'Unauthorized';
	}

	// Check connection limits
	const clientIp = getClientIp(request);
	const limitError = checkConnectionLimits(clientIp, user.id, config, set);
	if (limitError) return limitError;

	// Keep the token's iat/exp and hash for the expiry, blanket- and individual-revocation checks.
	const { accessTokenHash, tokenExpiresAt, tokenIssuedAt } = extractTokenState(
		request.headers.get('cookie'),
	);

	return {
		accessTokenHash,
		clientIp,
		lastValidatedAt: Date.now(),
		tokenExpiresAt,
		tokenIssuedAt,
		userId: user.id,
		wsUser: user,
	};
}

export { handleClose, handleMessage, handleOpen, handleUpgrade };
