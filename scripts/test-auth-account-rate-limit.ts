#!/usr/bin/env bun
/**
 * Gate: the account-level limit on sign-in and password-reset finds its account in the request body
 * (`remediation-20261202-auth-hooks-read-the-body-before-elysia-parses-it`, clause 2).
 *
 * The limiter runs at the transform stage, after Elysia's parse has consumed the body of these two
 * routes, both of which validate a t.Object. It used to read a clone there, the clone threw, and the
 * catch read that as "no account", so the limit meant to stop a distributed attempt on one account
 * never applied. This drives the real app over a real socket, with the proxy trusted so each attempt
 * comes from its own X-Forwarded-For address and the per-IP limit never trips:
 *
 *  1. AUTH_ACCOUNT_RATE_LIMIT_MAX_REQUESTS sign-ins for one account from as many addresses are
 *     answered, and the next is refused 429 with Retry-After. The gate fails if it never trips.
 *  2. A sign-in for another account, from a fresh address, still proceeds.
 *  3. The same holds for POST /api/v1/auth/forgot-password, keyed by its email.
 *  4. A body that is not JSON falls back to the per-IP limit alone: a fresh address is not refused,
 *     and its per-IP counter shows the attempt spent.
 */
import type { Server } from 'bun';

import { resolve } from 'node:path';
import { exit } from 'node:process';

import { getConfig } from '../backend/src/config/configLoader.ts';
import { AUTH_ACCOUNT_RATE_LIMIT_MAX_REQUESTS } from '../backend/src/constants/rateLimit.ts';
import { setBunServer } from '../backend/src/utils/serverRef.ts';
import { startFixture } from './lib/auth-ordering-fixture.ts';

const failures: string[] = [];
function fail(message: string): void {
	failures.push(message);
}

const fixture = await startFixture(resolve(import.meta.dir, '..'));
let server: Server<unknown> | undefined;
try {
	const config = getConfig();
	config.rateLimit.authEnabled = true;
	config.server.trustProxy = true;
	config.server.trustedProxies = ['127.0.0.1', '::1', '::ffff:127.0.0.1'];
	const { app } = fixture;
	server = Bun.serve({ fetch: (request) => app.handle(request), hostname: '127.0.0.1', port: 0 });
	setBunServer(server);
	const base = `http://127.0.0.1:${String(server.port)}/api/v1/auth`;

	let address = 0;
	/** One attempt from an address no earlier attempt used. */
	async function attempt(
		path: string,
		body: string,
		contentType = 'application/json',
	): Promise<Response> {
		address += 1;
		return fetch(`${base}/${path}`, {
			body,
			headers: {
				'content-type': contentType,
				origin: config.server.frontendUrl,
				// One address per attempt; the parser takes the rightmost untrusted entry.
				'x-forwarded-for': `198.51.100.${String(address)}`,
			},
			method: 'POST',
		});
	}

	/** Spend one account's budget from distinct addresses, then expect the next attempt refused. */
	async function expectAccountLimit(
		label: string,
		path: string,
		body: string,
		other: string,
	): Promise<void> {
		for (let i = 1; i <= AUTH_ACCOUNT_RATE_LIMIT_MAX_REQUESTS; i += 1) {
			const response = await attempt(path, body);
			if (response.status === 429) {
				fail(
					`${label}: attempt ${String(i)} was refused before the account budget was spent`,
				);
				return;
			}
		}
		const over = await attempt(path, body);
		if (over.status !== 429) {
			fail(
				`${label}: the attempt past the account budget must be 429, got ${String(over.status)}`,
			);
		} else if (!over.headers.get('retry-after')) {
			fail(`${label}: the 429 must carry Retry-After`);
		}
		const another = await attempt(path, other);
		if (another.status === 429) fail(`${label}: another account must still proceed, got 429`);
	}

	await expectAccountLimit(
		'login',
		'login',
		JSON.stringify({ password: 'not-the-password', username: 'account-limit-probe' }),
		JSON.stringify({ password: 'not-the-password', username: 'account-limit-other' }),
	);
	await expectAccountLimit(
		'forgot-password',
		'forgot-password',
		JSON.stringify({ email: 'account-limit-probe@example.com' }),
		JSON.stringify({ email: 'account-limit-other@example.com' }),
	);
	// The fallback must still be the per-IP limit, not no limit: the fresh address's counter shows
	// this one attempt spent.
	const notJson = await attempt('login', 'username=account-limit-probe', 'text/plain');
	const limit = Number(notJson.headers.get('x-ratelimit-limit'));
	const remaining = Number(notJson.headers.get('x-ratelimit-remaining'));
	if (notJson.status === 429) {
		fail('a body that is not JSON must fall back to the per-IP limit, got 429');
	} else if (!(limit > 0) || remaining !== limit - 1) {
		fail(
			`a body that is not JSON must count against the per-IP limit (limit ${String(limit)}, remaining ${String(remaining)})`,
		);
	}
} finally {
	await server?.stop(true);
	await fixture.dispose();
}

if (failures.length > 0) {
	console.error(`[FAIL] auth-account-rate-limit: ${String(failures.length)} failure(s)`);
	for (const failure of failures) console.error(`  - ${failure}`);
	exit(1);
}
console.log(
	`[OK] auth-account-rate-limit: sign-in and password reset each refuse an account's attempt ${String(AUTH_ACCOUNT_RATE_LIMIT_MAX_REQUESTS + 1)} from distinct addresses with 429 and Retry-After, another account still proceeds, and a body that is not JSON is counted by the per-IP limit alone.`,
);
