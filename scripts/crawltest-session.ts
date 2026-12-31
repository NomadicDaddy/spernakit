/**
 * Browser session management for crawltest: launch, login, start navigation,
 * browser recycling, and rate-limit flushing.
 */
import { Database } from 'bun:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer, { type Browser, type Cookie, type Page } from 'puppeteer';

import type { TestResults } from './crawltest-results';
import type { CrawlerOpts, CrawlerState } from './crawltest-types';

import { waitForContent } from './crawltest-types';
import { BUG_REPORT_WRITE, installWriteGuard } from './crawltest-writeguard';
import { RELEASE_VIEWPORT } from './lib/release-capture.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

// ---------------------------------------------------------------------------
// Session state — mutable container shared between crawler and helpers
// ---------------------------------------------------------------------------

export interface CrawlSession {
	browser: Browser | null;
	isLoggedIn: boolean;
	loginCredentials: { email: string; password: string } | null;
	page: null | Page;
	reLoginFailed: boolean;
}

/**
 * Flush rate limit entries so automated crawling isn't throttled by its own traffic.
 *
 * `readOnly` is required rather than defaulted because this write goes straight to SQLite and so
 * is invisible to the request-interception guard: a call site that forgot it would delete rows
 * while the run reports `Writes: blocked`, the one claim a read-only crawl has to keep. Three
 * separate paths reach here — startup, route discovery, and browser recycling — and guarding them
 * one at a time missed two of them. A required parameter makes the typechecker the regression
 * test: a fourth path cannot be added without answering the question.
 *
 * Skipping the flush costs a read-only crawl nothing, because dev configs ship
 * `rateLimit.enabled: false`.
 */
export function flushRateLimits(readOnly: boolean): void {
	if (readOnly) return;
	try {
		const defaultsPath = path.join(ROOT_DIR, 'backend', 'src', 'config', 'defaults.json');
		const defaults = JSON.parse(fs.readFileSync(defaultsPath, 'utf8')) as {
			app?: { slug?: string };
		};
		const slug = defaults.app?.slug ?? 'app';
		const dbPath = path.join(ROOT_DIR, 'data', `${slug}.db`);
		const db = new Database(dbPath);
		db.run('DELETE FROM rate_limit_entries');
		db.close();
	} catch {
		// DB may not exist yet (fresh setup) — safe to ignore
	}
}

// ---------------------------------------------------------------------------
// Launch
// ---------------------------------------------------------------------------

export async function launchSession(
	session: CrawlSession,
	attach: (page: Page) => void,
	state: CrawlerState,
	opts: CrawlerOpts,
): Promise<void> {
	session.browser = await puppeteer.launch({
		args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'],
		headless: true,
		protocolTimeout: 120_000,
	});
	// A private window, because Chrome's password manager is off there. In a normal one it steps in
	// after the first sign-in, and from then on the tab takes no typing and no clicks.
	const context = await session.browser.createBrowserContext();
	session.page = await context.newPage();
	await session.page.setViewport(RELEASE_VIEWPORT);
	// Before `attach`, and before anything navigates: request interception has to be in place from
	// the page's first request, and this is the only place a page is made — including the replacement
	// `recycleBrowser` builds mid-crawl, which is why the guard needs no second call site.
	if (opts.readOnly) {
		await installWriteGuard(session.page, state, opts.testBug ? [BUG_REPORT_WRITE] : []);
	}
	attach(session.page);
}

// ---------------------------------------------------------------------------
// Login
// ---------------------------------------------------------------------------

/**
 * Sign in through the login form and wait for the dashboard. On failure a screenshot goes to
 * `errorScreenshot`; crawltest keeps its old `scripts/login-error.png`, and the regression suite
 * passes a path inside its own run directory so a run never writes into the repository.
 */
export async function loginSession(
	session: CrawlSession,
	results: TestResults,
	opts: CrawlerOpts,
	email: string,
	password: string,
	errorScreenshot: `${string}.png` = 'scripts/login-error.png',
): Promise<void> {
	if (!session.page) throw new Error('Browser not initialized');

	console.log('🔐 Logging in...');
	try {
		console.log(`   Navigating to ${opts.baseUrl}/login...`);
		await session.page.goto(`${opts.baseUrl}/login`, {
			timeout: opts.timeout,
			waitUntil: 'networkidle2',
		});

		console.log('   Waiting for username field...');
		await session.page.waitForSelector('#username', { timeout: 15000 });

		console.log('   Entering credentials...');
		await session.page.type('#username', email, { delay: 10 });
		await session.page.type('#password', password, { delay: 10 });

		console.log('   Clicking submit button...');
		await session.page.click('button[type="submit"]');

		console.log('   Waiting for dashboard redirect...');
		await session.page.waitForFunction(() => location.pathname === '/dashboard', {
			timeout: 20000,
		});

		console.log('   Waiting for dashboard content to render...');
		await waitForContent(session.page, opts.pageSettleDelay);

		console.log('✅ Login successful');
		session.isLoggedIn = true;
		session.loginCredentials = { email, password };
	} catch (err: unknown) {
		const typedErr = err instanceof Error ? err : new Error(String(err));
		console.log(`❌ Login failed: ${typedErr.message}`);
		if (session.page) {
			console.log(`   Current URL: ${session.page.url()}`);
			try {
				await session.page.screenshot({ path: errorScreenshot });
				console.log(`   Screenshot saved to ${errorScreenshot}`);
			} catch {
				// Ignore screenshot errors
			}
		}
		results.addError('LOGIN_ERROR', typedErr.message, { stack: typedErr.stack });
		throw err;
	}
}

// ---------------------------------------------------------------------------
// Browser recycling — prevent CDP degradation on long crawls
// ---------------------------------------------------------------------------

/** What a browser holds of a session: its cookies, and what the app keeps for the tab. */
interface HeldSession {
	cookies: Cookie[];
	tabEntries: [string, string][];
}

const NO_SESSION: HeldSession = { cookies: [], tabEntries: [] };

async function readSession(page: Page): Promise<HeldSession> {
	return {
		cookies: await page.browserContext().cookies(),
		tabEntries: await page.evaluate(() => Object.entries(sessionStorage)),
	};
}

/** The session of the browser, or none when it no longer answers. */
async function heldSession(session: CrawlSession): Promise<HeldSession> {
	if (!session.page) return NO_SESSION;
	return Promise.race([
		readSession(session.page).catch(() => NO_SESSION),
		Bun.sleep(5000).then(() => NO_SESSION),
	]);
}

/**
 * Open the dashboard in a new browser with the session of the old one, and sign in only when that
 * has ended. An app allows few sign-ins at a time, and a long crawl restarts its browser often.
 */
async function openDashboard(
	page: Page,
	opts: CrawlerOpts,
	held: HeldSession,
	credentials: { email: string; password: string },
): Promise<void> {
	await page.browserContext().setCookie(...held.cookies);
	const { identifier } = await page.evaluateOnNewDocument((entries) => {
		for (const [key, value] of entries) sessionStorage.setItem(key, value);
	}, held.tabEntries);
	await page.goto(`${opts.baseUrl}/dashboard`, {
		timeout: opts.timeout,
		waitUntil: 'networkidle2',
	});
	await page.removeScriptToEvaluateOnNewDocument(identifier);

	// The app decides only after it has asked the server: until then the address says nothing.
	await page.waitForSelector('#main-content, #username', { timeout: 15000 });
	if (await page.$('#username')) {
		console.log('   🔐 No valid session, signing in...');
		await page.type('#username', credentials.email, { delay: 10 });
		await page.type('#password', credentials.password, { delay: 10 });
		await page.click('button[type="submit"]');
	}
	await page.waitForFunction(() => location.pathname === '/dashboard', { timeout: 20000 });
	await waitForContent(page, opts.pageSettleDelay);
}

export async function recycleBrowser(
	session: CrawlSession,
	opts: CrawlerOpts,
	attach: (page: Page) => void,
	state: CrawlerState,
): Promise<boolean> {
	if (session.reLoginFailed) return false;

	console.log('   ♻️  Recycling browser (CDP reset)...');
	flushRateLimits(opts.readOnly);
	state.recycling = true;
	try {
		const held = await heldSession(session);
		if (session.browser) {
			try {
				const closePromise = session.browser.close();
				const timer = Bun.sleep(5000).then(() => {
					throw new Error('close timeout');
				});
				await Promise.race([closePromise, timer]);
			} catch {
				const pid = session.browser.process()?.pid;
				if (pid) {
					try {
						process.kill(pid);
					} catch {
						// Process may already be dead
					}
				}
				await Bun.sleep(2000);
			}
			session.browser = null;
			session.page = null;
		}

		await launchSession(session, attach, state, opts);

		if (session.loginCredentials && session.page) {
			await openDashboard(session.page, opts, held, session.loginCredentials);

			// Verify dashboard actually rendered — if blank, the dev server may
			// be temporarily overwhelmed (e.g. after heavy database admin clicks).
			// Retry with increasing delays to let the server recover.
			for (let attempt = 0; attempt < 3; attempt++) {
				const contentLen = await session.page.evaluate(() => {
					const main = document.querySelector('main');
					return (main ?? document.body).innerText?.trim().length ?? 0;
				});
				if (contentLen > 50) break;
				const delay = 2000 * (attempt + 1);
				console.log(
					`   ⟳ Dashboard content sparse (${contentLen} chars), retrying in ${delay}ms...`,
				);
				await Bun.sleep(delay);
				await session.page.reload({
					timeout: opts.timeout,
					waitUntil: 'networkidle2',
				});
				await waitForContent(session.page, opts.pageSettleDelay);
			}
		}

		session.reLoginFailed = false;
		console.log('   ♻️  Browser recycled successfully');
		return true;
	} catch (err) {
		const msg = err instanceof Error ? err.message : String(err);
		console.log(`   ⚠️  Browser recycle failed: ${msg}`);
		session.reLoginFailed = true;
		return false;
	} finally {
		state.recycling = false;
	}
}
