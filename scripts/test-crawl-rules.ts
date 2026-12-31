#!/usr/bin/env bun
/**
 * Regression test for what a crawl accepts, against a small site in a real browser and with the
 * crawl's own code (crawltest-session, -visit, -public, -events, -discovery):
 *  1. A page that leads elsewhere is an error and doesn't count as visited. Its own first tab does.
 *  2. A 401 is an error, except for the requests that check or renew a session.
 *  3. A link to another host or port is not a page of the app, however its address begins.
 *  4. Every public page is opened, and one that should lead to the sign-in page but doesn't fails.
 *     So does one that ends at the same path on another site.
 *  5. During the visit with a made-up link, only the answer about that link may be a 404.
 *  6. Each page is recorded with the size it was really shown at, and another size is an error.
 */
import type { Page } from 'puppeteer';

import type { CrawlSession } from './crawltest-session.ts';
import type { CrawlerOpts, CrawlerState } from './crawltest-types.ts';

import { PUBLIC_PATHS } from '../frontend/src/routes/publicPaths.ts';
import { attachPageHandlers } from './crawltest-events.ts';
import { visitPublicPages } from './crawltest-public.ts';
import { TestResults } from './crawltest-results.ts';
import { appLinks, isExpectedLanding, isSignInRequest } from './crawltest-rules.ts';
import { launchSession } from './crawltest-session.ts';
import { visitRoute } from './crawltest-visit.ts';
import { RELEASE_VIEWPORT } from './lib/release-capture.ts';

let checks = 0;
function assert(condition: boolean, message: string): void {
	checks++;
	if (!condition) throw new Error(message);
}

const LEADS: Record<string, string> = {
	'/auth/callback': '/login',
	'/change-password': '/login',
	'/mfa-verify': '/login',
	'/reports': '/dashboard',
	'/settings': '/settings/application',
};
let refusedRequest = '';

const server = Bun.serve({
	fetch: ({ url }) => {
		const { pathname } = new URL(url);
		if (pathname.startsWith('/api/missing')) return new Response('{}', { status: 404 });
		if (pathname.startsWith('/api/')) return new Response('{}', { status: 401 });
		const target = LEADS[pathname];
		if (target) return Response.redirect(target, 302);
		const request = refusedRequest ? `<script>fetch('${refusedRequest}')</script>` : '';
		return new Response(
			`<!doctype html><title>x</title><main><h1>Page ${pathname}</h1><p>${'Some content. '.repeat(12)}</p></main>${request}`,
			{ headers: { 'content-type': 'text/html' } },
		);
	},
	port: 0,
});
const BASE = `http://127.0.0.1:${String(server.port)}`;

function checkRules(): void {
	const landing = (from: string, to: string): boolean =>
		isExpectedLanding(`${BASE}${from}`, `${BASE}${to}`);
	for (const [from, to] of [
		['/settings', '/settings/application'],
		['/workspaces/1/settings', '/workspaces/1/settings/general'],
		['/admin', '/settings/application'],
		['/', '/dashboard'],
		['/settings/database?panel=erd', '/settings/database?table=users'],
		['/profile/', '/profile'],
	] as const) {
		assert(landing(from, to), `${from} may end at ${to}`);
	}
	for (const [from, to] of [
		['/settings/users', '/dashboard'],
		['/settings/users', '/login'],
		['/settings/users', '/settings/application'],
		['/settings', '/settings-old'],
		['/', '/login'],
		['/admin', '/dashboard'],
	] as const) {
		assert(!landing(from, to), `${from} must not end at ${to}`);
	}
	assert(
		!isExpectedLanding('http://app.test/a', 'http://app.test.example/a'),
		'the same path on another host is another page',
	);

	for (const name of ['login', 'me', 'refresh']) {
		assert(isSignInRequest(`${BASE}/api/v1/auth/${name}`), `auth/${name} may answer 401`);
	}
	assert(!isSignInRequest(`${BASE}/api/v1/users?next=/api/v1/auth/me`), 'no other request may');

	const links = appLinks(
		[
			'http://app.test:3330/dashboard',
			'http://app.test:3330/login',
			'http://app.test:33301/dashboard',
			'http://app.test:3330.example/dashboard',
			'http://other.test/dashboard',
			'mailto:someone@example.com',
		].filter((url) => URL.canParse(url)),
		'http://app.test:3330/',
	);
	assert(links.join() === 'http://app.test:3330/dashboard', `only the app's own page: ${links}`);
	const sameStart = appLinks(
		['http://app.test.example/a', 'http://app.test/a'],
		'http://app.test',
	);
	assert(sameStart.join() === 'http://app.test/a', 'a host that begins alike is another host');
}

const session: CrawlSession = {
	browser: null,
	isLoggedIn: true,
	loginCredentials: null,
	page: null,
	reLoginFailed: false,
};
const state: CrawlerState = {
	blockedWrites: [],
	cleaningUp: false,
	consecutiveScreenshotFailures: 0,
	createdTestDashboardId: null,
	csrfToken: null,
	expected404: null,
	navigationCount: 0,
	recycling: false,
	screenshotDirCreated: false,
};
const opts: CrawlerOpts = {
	baseUrl: BASE,
	capturesVitals: false,
	contentMinLength: 50,
	interactionDelay: 0,
	loginCredentials: null,
	pageSettleDelay: 50,
	readOnly: true,
	screenshotDir: null,
	testBug: false,
	timeout: 15_000,
};
let results = new TestResults();

function attach(page: Page): void {
	attachPageHandlers(page, () => ({
		isLoggedIn: session.isLoggedIn,
		page: session.page,
		results,
		state,
	}));
}

/** Visit one page with fresh results, and wait for a request the page makes. */
async function visit(path: string): Promise<TestResults> {
	results = new TestResults();
	await visitRoute(session, results, opts, state, '.', `${BASE}${path}`, async () => false);
	await Bun.sleep(150);
	return results;
}

async function checkInBrowser(): Promise<void> {
	await launchSession(session, attach, state, opts);

	const tab = await visit('/settings');
	assert(tab.errors.length === 0, `the first tab is no error: ${JSON.stringify(tab.errors)}`);
	assert(
		[...tab.visitedUrls].join() === `${BASE}/settings/application`,
		`only the page that was shown counts as visited: ${[...tab.visitedUrls].join()}`,
	);
	const size = tab.contentAssertions[0]?.viewport;
	assert(
		size?.width === RELEASE_VIEWPORT.width && size.height === RELEASE_VIEWPORT.height,
		`the page is recorded with its size: ${JSON.stringify(size)}`,
	);

	const bounced = await visit('/reports');
	assert(bounced.errors[0]?.type === 'REDIRECT_ERROR', 'a page that leads elsewhere is an error');
	assert(bounced.visitedUrls.size === 0, 'and is not visited');

	refusedRequest = '/api/v1/users';
	const refused = await visit('/files');
	assert(refused.networkErrors[0]?.status === 401, 'a 401 while signed in is an error');
	state.recycling = true;
	assert((await visit('/files')).networkErrors.length === 0, 'but not during a new sign-in');
	state.recycling = false;
	refusedRequest = '/api/v1/auth/refresh';
	assert((await visit('/files')).networkErrors.length === 0, 'nor when a session is renewed');
	refusedRequest = '';

	await session.page?.setViewport({ height: 1080, width: 1920 });
	assert(
		(await visit('/files')).errors[0]?.type === 'VIEWPORT_ERROR',
		'another size is an error',
	);
	await session.page?.setViewport(RELEASE_VIEWPORT);

	const openPublicPages = async (): Promise<TestResults> => {
		results = new TestResults();
		await visitPublicPages(session, results, opts, state, '.');
		return results;
	};
	const open = await openPublicPages();
	assert(open.errors.length === 0, `the public pages open: ${JSON.stringify(open.errors)}`);
	const paths = Object.values(PUBLIC_PATHS);
	assert(open.contentAssertions.length === paths.length, 'each one was looked at');
	const shown = [...open.visitedUrls].map((url) => new URL(url).pathname);
	for (const path of paths.filter((entry) => !LEADS[entry])) {
		const concrete = path.replace(/:\w+/g, 'invalid-token');
		assert(shown.includes(concrete), `${concrete} was shown`);
	}

	refusedRequest = '/api/missing/invalid-token';
	const linkGone = await openPublicPages();
	await Bun.sleep(150);
	assert(
		linkGone.networkErrors.length === paths.filter((path) => !path.includes(':')).length,
		`a 404 about the made-up link counts on every page but its own: ${JSON.stringify(linkGone.networkErrors)}`,
	);
	refusedRequest = '/api/missing/image';
	const otherGone = await openPublicPages();
	await Bun.sleep(150);
	assert(
		otherGone.networkErrors.length === paths.length,
		'a 404 about anything else counts there, too',
	);
	refusedRequest = '';

	const away = Bun.serve({
		fetch: () =>
			new Response(`<main><h1>Elsewhere</h1>${'Some content. '.repeat(12)}</main>`, {
				headers: { 'content-type': 'text/html' },
			}),
		port: 0,
	});
	LEADS['/register'] = `http://127.0.0.1:${String(away.port)}/register`;
	const elsewhere = await openPublicPages();
	assert(
		elsewhere.errors.length === 1 && elsewhere.errors[0]?.type === 'REDIRECT_ERROR',
		'the same path on another site is an error',
	);
	delete LEADS['/register'];
	await away.stop(true);

	delete LEADS['/change-password'];
	const stays = await openPublicPages();
	assert(
		stays.errors.length === 1 && stays.errors[0]?.message.includes('/change-password') === true,
		'a page that no longer leads to the sign-in page is an error',
	);
}

try {
	checkRules();
	await checkInBrowser();
	console.log(`[OK] the crawl accepts only what it should (${String(checks)} checks)`);
} catch (err) {
	console.error(`[FAIL] crawl rules: ${err instanceof Error ? err.message : String(err)}`);
	process.exitCode = 1;
} finally {
	await session.browser?.close();
	await server.stop(true);
}
