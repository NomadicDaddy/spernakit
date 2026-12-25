#!/usr/bin/env bun
/**
 * Gate: the account-level limit on sign-in and password-reset finds its account in the request body
 * (`remediation-20261202-auth-hooks-read-the-body-before-elysia-parses-it`, clause 2).
 *
 * The limiter runs at the transform stage, after Elysia's parse has consumed the body of these two
 * routes, both of which validate a t.Object. It used to read a clone there, the clone threw, and the
 * catch read that as "no account", so the limit meant to stop a distributed attempt on one account
 * never applied. It then parsed the captured text as JSON, so a form body, or a field the route does
 * not read, stepped around the limit; now it reads the parsed body. This drives the real app over a real socket, with the proxy trusted so each attempt
 * comes from its own X-Forwarded-For address and the per-IP limit never trips:
 *
 *  1. AUTH_ACCOUNT_RATE_LIMIT_MAX_REQUESTS sign-ins for one account from as many addresses are
 *     answered, and the next is refused 429 with Retry-After. The gate fails if it never trips.
 *  2. A sign-in for another account, from a fresh address, still proceeds.
 *  3. The same holds for POST /api/v1/auth/forgot-password, keyed by its email.
 *  4. A body that is not JSON falls back to the per-IP limit alone: a fresh address is not refused,
 *     and its per-IP counter shows the attempt spent.
 *  5. JSON, URL-encoded and multipart attempts for one account draw on one budget, and a changing
 *     account name in a field the route does not read moves nothing to another bucket.
 *  6. A body that breaks off mid-read is answered 400 on both routes, spends its per-IP counter, and
 *     leaves the account it began to name with its whole budget.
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
		body: BodyInit,
		contentType: null | string = 'application/json',
	): Promise<Response> {
		address += 1;
		return fetch(`${base}/${path}`, {
			body,
			headers: {
				// Without one, fetch names the format of a form body itself.
				...(contentType === null ? {} : { 'content-type': contentType }),
				origin: config.server.frontendUrl,
				// One address per attempt; the parser takes the rightmost untrusted entry.
				'x-forwarded-for': `198.51.100.${String(address)}`,
			},
			method: 'POST',
		});
	}

	/** A string is sent as JSON; a form body names its own format. */
	function send(path: string, body: BodyInit): Promise<Response> {
		return attempt(path, body, typeof body === 'string' ? 'application/json' : null);
	}

	/**
	 * Spend one account's budget from distinct addresses, then expect the next attempt refused.
	 * `body` builds each attempt's body, so the attempts can differ in everything but the account.
	 */
	async function expectAccountLimit(
		label: string,
		path: string,
		body: (attemptNumber: number) => BodyInit,
		other: string,
	): Promise<void> {
		for (let i = 1; i <= AUTH_ACCOUNT_RATE_LIMIT_MAX_REQUESTS; i += 1) {
			const response = await send(path, body(i));
			if (response.status === 429) {
				fail(
					`${label}: attempt ${String(i)} was refused before the account budget was spent`,
				);
				return;
			}
		}
		const over = await send(path, body(AUTH_ACCOUNT_RATE_LIMIT_MAX_REQUESTS + 1));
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
		() => JSON.stringify({ password: 'not-the-password', username: 'account-limit-probe' }),
		JSON.stringify({ password: 'not-the-password', username: 'account-limit-other' }),
	);
	await expectAccountLimit(
		'forgot-password',
		'forgot-password',
		() => JSON.stringify({ email: 'account-limit-probe@example.com' }),
		JSON.stringify({ email: 'account-limit-other@example.com' }),
	);
	/** One sign-in as each format the parser accepts, in turn. */
	function inTurn(fields: Record<string, string>, attemptNumber: number): BodyInit {
		if (attemptNumber % 3 === 0) return new URLSearchParams(fields);
		if (attemptNumber % 3 === 1) return JSON.stringify(fields);
		const form = new FormData();
		for (const [name, value] of Object.entries(fields)) form.set(name, value);
		return form;
	}
	await expectAccountLimit(
		'login in mixed formats',
		'login',
		(i) => inTurn({ password: 'not-the-password', username: 'Mixed-Format-Probe ' }, i),
		JSON.stringify({ password: 'not-the-password', username: 'mixed-format-other' }),
	);
	await expectAccountLimit(
		'forgot-password with a changing username',
		'forgot-password',
		(i) => inTurn({ email: 'stray-probe@example.com', username: `stray-${String(i)}` }, i),
		JSON.stringify({ email: 'stray-other@example.com' }),
	);

	/**
	 * Break a body off mid-read. Through the app rather than the socket, because a client whose own
	 * body fails never sees the answer. These share one address, so the counter must fall by one.
	 */
	async function breakOff(path: string, start: string): Promise<number> {
		const body = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(new TextEncoder().encode(start));
				controller.error(new Error('client went away mid-body'));
			},
		});
		const headers = { 'content-type': 'application/json', origin: config.server.frontendUrl };
		const response = await app.handle(
			new Request(`http://localhost/api/v1/auth/${path}`, { body, headers, method: 'POST' }),
		);
		if (response.status !== 400) {
			fail(`${path}: a body that breaks off must be 400, got ${String(response.status)}`);
		}
		return Number(response.headers.get('x-ratelimit-remaining') ?? Number.NaN);
	}
	const first = await breakOff('login', '{"username":"broken-body-probe",');
	const second = await breakOff('login', '{"username":"broken-body-probe",');
	const third = await breakOff('forgot-password', '{"email":"broken-body-probe@example.com",');
	if (second !== first - 1 || third !== second - 1) {
		fail(
			`each body that breaks off must spend the per-IP counter (${[first, second, third].join(', ')})`,
		);
	}
	await expectAccountLimit(
		'login after broken bodies',
		'login',
		() => JSON.stringify({ password: 'not-the-password', username: 'broken-body-probe' }),
		JSON.stringify({ password: 'not-the-password', username: 'broken-body-other' }),
	);
	await expectAccountLimit(
		'forgot-password after broken bodies',
		'forgot-password',
		() => JSON.stringify({ email: 'broken-body-probe@example.com' }),
		JSON.stringify({ email: 'broken-body-other@example.com' }),
	);
	// Give any stray rejection from the failed reads a turn to surface before the verdict.
	await Bun.sleep(50);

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
	`[OK] auth-account-rate-limit: sign-in and password reset each refuse an account's attempt ${String(AUTH_ACCOUNT_RATE_LIMIT_MAX_REQUESTS + 1)} from distinct addresses with 429 and Retry-After, in every body format and whatever other fields say, another account still proceeds, and a body that is not JSON or breaks off is counted by the per-IP limit alone.`,
);
