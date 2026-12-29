/**
 * Checks that nothing but the host of an alert webhook's address gets out, used by
 * test-webhook-tls-name.ts. The path, the query or the user name in it often is the credential.
 */
import net from 'node:net';

import { getConfig } from '../../backend/src/config/configLoader.ts';
import { getRedactedConfigSnapshot } from '../../backend/src/config/runtimeConfigSnapshot.ts';
import {
	failureReason,
	sendWebhookRequest,
} from '../../backend/src/services/notification/alertWebhook.ts';
import { initializeIsolatedConfig } from './isolated-config.ts';

type Equal = (actual: unknown, expected: unknown, message: string) => void;

const HIDDEN = ['made-up-user', 'made-up-pass', 'made-up-path', 'made-up-query'] as const;
/** For the server that never answers. The others answer at once, and get time on a busy computer. */
const SILENT_TIMEOUT_MS = 700;
const TIMEOUT_MS = 10_000;

function addressAt(scheme: 'http' | 'https', host: string): string {
	const [user, pass, path, query] = HIDDEN;
	return `${scheme}://${user}:${pass}@${host}/services/it's/${path}?token=${query}`;
}

function holdsHidden(value: unknown): boolean {
	const text = JSON.stringify(value);
	return HIDDEN.some((part) => text.includes(part));
}

/** Under Settings > Runtime Config, only the host is shown. */
function checkRuntimeConfigView(equal: Equal): void {
	initializeIsolatedConfig();
	const { webhook } = getConfig().alerting;
	const shown = (url: string): unknown => {
		webhook.url = url;
		const snapshot = getRedactedConfigSnapshot();
		equal(
			holdsHidden(snapshot),
			false,
			'Runtime Config shows no part of the address but the host',
		);
		return (snapshot['alerting']?.['webhook'] as { url?: unknown }).url;
	};
	equal(
		shown(addressAt('https', 'hooks.example.com:8443')),
		'hooks.example.com:8443',
		'Runtime Config shows the host of the webhook',
	);
	equal(shown(''), '(not set)', 'Runtime Config says when no webhook is set');
	equal(shown('made-up-path'), '[REDACTED]', "Runtime Config masks an address it can't read");
	for (const other of ['mailto:made-up-user', 'slack://made-up-path'])
		equal(shown(other), '[REDACTED]', 'Runtime Config masks an address of another scheme');
}

/** A server on 127.0.0.1 that handles each connection in its own way. */
async function serve(
	handle: (socket: net.Socket) => void,
): Promise<{ port: number; server: net.Server }> {
	const server = net.createServer((socket) => {
		socket.on('error', () => socket.destroy());
		handle(socket);
	});
	await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
	return { port: (server.address() as net.AddressInfo).port, server };
}

/**
 * Real requests that fail, each to the configured name and to the address it resolves to, which is
 * the one the sender uses. The reason has to tell them apart, for whoever reads the log.
 */
async function checkFailedRequests(
	equal: Equal,
	logged: (value: unknown) => string,
): Promise<void> {
	const silent = await serve((socket) => socket.resume());
	const early = await serve((socket) => socket.once('data', () => socket.destroy()));
	const mail = await serve((socket) =>
		socket.once('data', () => socket.write('220 mail ready\r\n')),
	);
	const plain = await serve((socket) =>
		socket.once('data', () => socket.end('HTTP/1.1 400 Bad Request\r\n\r\n')),
	);
	const closed = await serve((socket) => socket.destroy());
	await new Promise((done) => closed.server.close(done));

	const kinds = [
		{
			name: 'refused',
			port: closed.port,
			reason: 'ECONNREFUSED',
			scheme: 'http',
			timeoutMs: TIMEOUT_MS,
		},
		{
			name: 'timeout',
			port: silent.port,
			reason: 'timed out',
			scheme: 'http',
			timeoutMs: SILENT_TIMEOUT_MS,
		},
		{
			name: 'closed early',
			port: early.port,
			reason: 'ECONNRESET',
			scheme: 'http',
			timeoutMs: TIMEOUT_MS,
		},
		{
			name: 'not HTTP',
			port: mail.port,
			reason: 'Malformed_HTTP_Response',
			scheme: 'http',
			timeoutMs: TIMEOUT_MS,
		},
		{
			name: 'no TLS',
			port: plain.port,
			reason: 'EPROTO',
			scheme: 'https',
			timeoutMs: TIMEOUT_MS,
		},
	] as const;
	const targets = kinds.flatMap(({ name, port, reason, scheme, timeoutMs }) =>
		['localhost', '127.0.0.1'].map((host) => ({
			name: `${name} at ${host}`,
			reason,
			timeoutMs,
			url: addressAt(scheme, `${host}:${String(port)}`),
		})),
	);
	const results = await Promise.all(
		targets.map(async ({ timeoutMs, url }) =>
			sendWebhookRequest(url, {}, {}, timeoutMs, undefined),
		),
	);
	for (const [index, result] of results.entries()) {
		const { name = '', reason = '' } = targets[index] ?? {};
		const { error = '' } = result;
		equal(result.ok, false, `${name}: the request fails`);
		equal(error, reason, `${name}: the error says why`);
		equal(holdsHidden(result), false, `${name}: the returned error holds only the host`);
		equal(
			holdsHidden(logged({ error })),
			false,
			`${name}: the logged line holds only the host`,
		);
	}
	for (const { server } of [silent, early, mail, plain]) server.close();
}

/** Errors that no server here can cause: what isn't a plain code must not be passed on. */
function checkUnknownErrors(equal: Equal): void {
	const address = addressAt('https', 'hooks.example.com');
	const withCode = Object.assign(new Error(address), { code: `failed at ${address}` });
	for (const err of [withCode, new Error(address), address])
		equal(
			failureReason(err),
			'request failed',
			'An error without a plain code is not passed on',
		);
}

export async function checkWebhookAddress(
	equal: Equal,
	logged: (value: unknown) => string,
): Promise<void> {
	checkRuntimeConfigView(equal);
	checkUnknownErrors(equal);
	await checkFailedRequests(equal, logged);
}
