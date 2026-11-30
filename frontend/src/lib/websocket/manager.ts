import { WS_CLOSE_AUTHORIZATION_CHANGED } from 'spernakit-shared';

import type { WsMessage } from './types';

import { dispatchToHandlers } from './dispatcher';
import { Heartbeat } from './heartbeat';
import { checkBackendReachable, ReconnectScheduler } from './reconnect';
import {
	addRetrySignalListeners,
	isRetrySignal,
	removeRetrySignalListeners,
	type RetrySignalHandler,
} from './retrySignals';
import { getWsUrl } from './utils';

type ConnectionState = 'connected' | 'connecting' | 'disconnected';

const STRICT_MODE_DISCONNECT_DELAY_MS = 250;

class WebSocketManager {
	private static instance: null | WebSocketManager = null;
	private ws: null | WebSocket = null;
	private disconnectTimeout: null | ReturnType<typeof setTimeout> = null;
	private heartbeat = new Heartbeat(() => this.ws);
	private reconnectScheduler = new ReconnectScheduler(
		() => {
			void this.doConnect();
		},
		() => {
			void this.probeBackendAndReconnect();
		},
	);
	private intentionalClose = false;
	/**
	 * Set when the server closed the socket because the user's identity is no longer authorized
	 * (WS_CLOSE_AUTHORIZATION_CHANGED). No reconnect, liveness probe or retry signal reopens it;
	 * only an explicit connect(), as after signing in again, does.
	 */
	private authorizationClosed = false;
	private setConnectionState: ((state: ConnectionState) => void) | null = null;
	private subscribers = 0;

	private retrySignalHandler: null | RetrySignalHandler = null;

	private constructor() {}

	public static getInstance(): WebSocketManager {
		if (!WebSocketManager.instance) {
			WebSocketManager.instance = new WebSocketManager();
		}
		return WebSocketManager.instance;
	}

	/**
	 * Register the single connection-state callback and increment the mount counter.
	 * Only one callback is retained (latest wins). The subscriber counter tracks
	 * React StrictMode mount/unmount pairs to determine when to disconnect.
	 */
	public subscribe(setConnectionState: (state: ConnectionState) => void): void {
		this.subscribers++;
		this.setConnectionState = setConnectionState;
		this.clearDisconnectTimer();

		const socket = this.ws;
		if (socket && socket.readyState === socket.OPEN) {
			setConnectionState('connected');
		} else if (socket && socket.readyState === socket.CONNECTING) {
			setConnectionState('connecting');
		}

		this.startRetrySignalListeners();
	}

	public unsubscribe(): void {
		if (this.subscribers <= 0) {
			if (import.meta.env.DEV) {
				console.warn('[WS] unsubscribe called when subscriber count is already zero');
			}
			return;
		}
		this.subscribers = Math.max(0, this.subscribers - 1);
		if (this.subscribers <= 0) {
			this.scheduleDisconnect();
		}
	}

	public connect(): void {
		this.authorizationClosed = false;
		this.reconnectScheduler.resetAttempts();
		void this.doConnect();
	}

	/** Subscribe the active socket to an authorized server-side channel. */
	public subscribeChannel(channel: string): void {
		this.sendChannelCommand('subscribe', channel);
	}

	/** Unsubscribe the active socket from a server-side channel. */
	public unsubscribeChannel(channel: string): void {
		this.sendChannelCommand('unsubscribe', channel);
	}

	private async doConnect(): Promise<void> {
		if (this.hasActiveSocket()) return;
		if (this.subscribers <= 0 || this.authorizationClosed) return;

		this.intentionalClose = false;
		this.setConnectionState?.('connecting');

		const backendReachable = await checkBackendReachable();
		// An authorization close may have landed during the await: open nothing and schedule nothing.
		if (this.authorizationClosed) {
			this.setConnectionState?.('disconnected');
			return;
		}
		if (!backendReachable || this.intentionalClose || this.subscribers <= 0) {
			this.setConnectionState?.('disconnected');
			this.handleUnavailableBackend();
			return;
		}
		if (this.hasActiveSocket()) return;

		this.ws = new WebSocket(getWsUrl());
		this.ws.onopen = () => this.handleOpen();
		this.ws.onmessage = (event) => this.handleMessage(event);
		this.ws.onclose = (event) => this.handleClose(event.code);
		this.ws.onerror = () => {
			// Error will trigger onclose, which handles reconnection
		};
	}

	private handleOpen(): void {
		this.reconnectScheduler.resetAttempts();
		this.setConnectionState?.('connected');
		// Clear every timer, the reconnect scheduler's included, before the heartbeat starts.
		this.clearTimers();
		this.heartbeat.start();
	}

	private hasActiveSocket(): boolean {
		const socket = this.ws;
		if (!socket) return false;
		return socket.readyState === socket.OPEN || socket.readyState === socket.CONNECTING;
	}

	private handleMessage(event: MessageEvent): void {
		let msg: WsMessage;
		try {
			msg = JSON.parse(event.data as string) as WsMessage;
		} catch {
			if (import.meta.env.DEV) console.warn('[WS] Failed to parse message');
			return;
		}

		if (msg.type === 'pong') {
			this.heartbeat.pongReceived();
			return;
		}

		dispatchToHandlers(msg);
	}

	private handleClose(code: number): void {
		this.ws = null;
		this.clearTimers();
		this.setConnectionState?.('disconnected');

		if (code === WS_CLOSE_AUTHORIZATION_CHANGED) {
			// Reconnecting would only be refused again: wait for an explicit connect().
			this.authorizationClosed = true;
			this.reconnectScheduler.resetAttempts();
			return;
		}

		if (this.intentionalClose || this.subscribers <= 0) {
			return;
		}

		this.reconnectScheduler.scheduleAttempt();
	}

	private handleUnavailableBackend(): void {
		this.clearTimers();
		this.setConnectionState?.('disconnected');

		if (this.intentionalClose || this.subscribers <= 0) {
			return;
		}

		this.reconnectScheduler.scheduleAttempt();
	}

	/** True once the socket was closed for good: by disconnect() or by an authorization close. */
	private isTerminallyClosed(): boolean {
		return this.intentionalClose || this.authorizationClosed;
	}

	private async probeBackendAndReconnect(): Promise<void> {
		if (this.isTerminallyClosed()) return;
		if (this.subscribers <= 0 || this.hasActiveSocket()) return;

		const backendReachable = await checkBackendReachable();
		// Re-check after the await, so a stale completion respects a close that landed meanwhile.
		if (this.isTerminallyClosed()) return;
		if (!backendReachable) {
			this.reconnectScheduler.scheduleLivenessProbe();
			return;
		}

		this.reconnectScheduler.resetAttempts();
		void this.doConnect();
	}

	public disconnect(): void {
		this.intentionalClose = true;
		this.clearDisconnectTimer();
		this.clearTimers();
		this.stopRetrySignalListeners();
		this.reconnectScheduler.resetAttempts();

		if (this.ws) {
			// Detach handlers before closing to prevent stale onclose from
			// destroying a new connection created during React StrictMode remount
			this.ws.onopen = null;
			this.ws.onmessage = null;
			this.ws.onclose = null;
			this.ws.onerror = null;
			this.ws.close();
			this.ws = null;
		}

		if (this.setConnectionState) {
			this.setConnectionState('disconnected');
		}
	}

	private scheduleDisconnect(): void {
		this.clearDisconnectTimer();
		this.disconnectTimeout = setTimeout(() => {
			if (this.subscribers <= 0) {
				this.disconnect();
			}
		}, STRICT_MODE_DISCONNECT_DELAY_MS);
	}

	private sendChannelCommand(type: 'subscribe' | 'unsubscribe', channel: string): void {
		const socket = this.ws;
		if (socket === null || socket.readyState !== socket.OPEN) return;

		try {
			socket.send(JSON.stringify({ channel, type }));
		} catch {
			socket.close();
		}
	}

	private startRetrySignalListeners(): void {
		if (this.retrySignalHandler) return;

		this.retrySignalHandler = (event?: Event) => {
			if (!isRetrySignal(event)) return;
			if (this.intentionalClose) return;
			const socket = this.ws;
			if (socket && socket.readyState === socket.OPEN) {
				this.heartbeat.sendPing();
				return;
			}
			if (socket && socket.readyState === socket.CONNECTING) return;

			void this.probeBackendAndReconnect();
		};

		addRetrySignalListeners(this.retrySignalHandler);
	}

	private stopRetrySignalListeners(): void {
		if (this.retrySignalHandler) {
			removeRetrySignalListeners(this.retrySignalHandler);
			this.retrySignalHandler = null;
		}
	}

	private clearTimers(): void {
		this.heartbeat.clear();
		this.reconnectScheduler.clearTimers();
	}

	private clearDisconnectTimer(): void {
		if (this.disconnectTimeout) {
			clearTimeout(this.disconnectTimeout);
			this.disconnectTimeout = null;
		}
	}
}

export { WebSocketManager };
