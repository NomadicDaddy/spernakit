/**
 * WebSocket close codes the backend sends and the frontend acts on.
 *
 * Shared so both sides read the same number.
 */

/**
 * The connection's identity is no longer authorized: the account was deleted or locked while the
 * socket was open. An application code (4000-4999), so the client can tell it from a transient
 * close and stop reconnecting until the user signs in again.
 */
const WS_CLOSE_AUTHORIZATION_CHANGED = 4403;

export { WS_CLOSE_AUTHORIZATION_CHANGED };
