/** Takes the session of a crawl over into a new browser. */
import type { Cookie, Page } from 'puppeteer';

import type { CrawlerOpts } from './crawltest-types';

import { waitForContent } from './crawltest-types';

/** What a browser holds of a session: its cookies, and what the app keeps for the tab. */
export interface HeldSession {
	cookies: Cookie[];
	tabEntries: [string, string][];
}

const NO_SESSION: HeldSession = { cookies: [], tabEntries: [] };

async function readSession(page: Page, origin: string): Promise<HeldSession> {
	return {
		cookies: await page.browserContext().cookies(),
		tabEntries: await page.evaluate(
			(appOrigin) => (location.origin === appOrigin ? Object.entries(sessionStorage) : []),
			origin,
		),
	};
}

/** The session of the browser, or none when it no longer answers. */
export async function heldSession(page: null | Page, opts: CrawlerOpts): Promise<HeldSession> {
	if (!page) return NO_SESSION;
	return Promise.race([
		readSession(page, new URL(opts.baseUrl).origin).catch(() => NO_SESSION),
		Bun.sleep(5000).then(() => NO_SESSION),
	]);
}

/** Load the dashboard with the entries of the old tab. No frame and no other site gets them. */
async function loadWithEntries(
	page: Page,
	opts: CrawlerOpts,
	tabEntries: [string, string][],
): Promise<void> {
	const { identifier } = await page.evaluateOnNewDocument(
		(appOrigin, entries) => {
			if (window !== window.top || location.origin !== appOrigin) return;
			for (const [key, value] of entries) sessionStorage.setItem(key, value);
		},
		new URL(opts.baseUrl).origin,
		tabEntries,
	);
	try {
		await page.goto(`${opts.baseUrl}/dashboard`, {
			timeout: opts.timeout,
			waitUntil: 'networkidle2',
		});
	} finally {
		await page.removeScriptToEvaluateOnNewDocument(identifier);
	}
}

/**
 * Open the dashboard in a new browser with the session of the old one, and sign in only when that
 * has ended. An app allows few sign-ins at a time, and a long crawl restarts its browser often.
 */
export async function openDashboard(
	page: Page,
	opts: CrawlerOpts,
	held: HeldSession,
	credentials: { email: string; password: string },
): Promise<void> {
	await page.browserContext().setCookie(...held.cookies);
	await loadWithEntries(page, opts, held.tabEntries);

	// The app decides only after it has asked the server: until then the address says nothing.
	await page.waitForSelector('#main-content, #username', { timeout: 15000 });
	const shown = await page.evaluate(() => ({ origin: location.origin, path: location.pathname }));
	if (shown.origin !== new URL(opts.baseUrl).origin) {
		throw new Error(`the dashboard led to another site: ${shown.origin}`);
	}
	if (shown.path === '/login') {
		console.log('   🔐 No valid session, signing in...');
		await page.type('#username', credentials.email, { delay: 10 });
		await page.type('#password', credentials.password, { delay: 10 });
		await page.click('button[type="submit"]');
	}
	await page.waitForFunction(
		(appOrigin) => location.origin === appOrigin && location.pathname === '/dashboard',
		{ timeout: 20000 },
		shown.origin,
	);
	await waitForContent(page, opts.pageSettleDelay);
}
