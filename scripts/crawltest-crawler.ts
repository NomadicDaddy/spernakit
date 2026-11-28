import type { Page } from 'puppeteer';

/**
 * WebCrawler — orchestrates the crawltest run: discovery, per-route visits,
 * browser recycling, special-page tests, and cleanup.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import type { CrawlEventContext } from './crawltest-events';
import type { CrawlSession } from './crawltest-session';
import type { CrawlerOptions, CrawlerOpts, CrawlerState } from './crawltest-types';

import { discoverRoutes } from './crawltest-discovery';
import { attachPageHandlers } from './crawltest-events';
import {
	cleanupTestData,
	ensureTestDashboard,
	test404Page,
	testBugReport,
	workspaceSettingsRoutes,
} from './crawltest-pages';
import { TestResults } from './crawltest-results';
import {
	flushRateLimits,
	launchSession,
	loginSession,
	recycleBrowser,
	screenshotPreLoginPages,
} from './crawltest-session';
import { BROWSER_RECYCLE_INTERVAL } from './crawltest-types';
import { visitRoute } from './crawltest-visit';
import { summarizeBlockedWrites } from './crawltest-writeguard';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

export class WebCrawler {
	private baseUrl: string;
	private contentMinLength: number;
	private interactionDelay: number;
	private maxDepth: number;
	private pageSettleDelay: number;
	private readOnly: boolean;
	private results: TestResults;
	private screenshotDir: null | string;
	private seedRoutes: string[];
	private session: CrawlSession;
	private singlePage: null | string;
	private startFromRoute: null | string;
	private state: CrawlerState;
	private test404Flag: boolean;
	private testBugFlag: boolean;
	private timeout: number;

	constructor(baseUrl: string, options: CrawlerOptions = {}) {
		this.baseUrl = baseUrl;
		this.maxDepth = options.maxDepth ?? 3;
		this.timeout = options.timeout ?? 30000;
		this.interactionDelay = options.interactionDelay ?? 400;
		this.pageSettleDelay = options.pageSettleDelay ?? 500;
		this.contentMinLength = options.contentMinLength ?? 50;
		this.readOnly = options.readOnly ?? true;
		this.screenshotDir = options.screenshotDir ?? null;
		this.seedRoutes = options.seedRoutes ?? [];
		this.singlePage = options.page ?? null;
		this.startFromRoute = options.startFrom ?? null;
		this.test404Flag = options.test404 ?? false;
		this.testBugFlag = options.testBug ?? false;
		this.results = new TestResults();
		this.session = {
			browser: null,
			isLoggedIn: false,
			loginCredentials: null,
			page: null,
			reLoginFailed: false,
		};
		this.state = {
			blockedWrites: [],
			cleaningUp: false,
			consecutiveScreenshotFailures: 0,
			createdTestDashboardId: null,
			csrfToken: null,
			navigationCount: 0,
			screenshotDirCreated: false,
			testing404: false,
		};
	}

	// -----------------------------------------------------------------------
	// Shared context accessors
	// -----------------------------------------------------------------------

	private get opts(): CrawlerOpts {
		return {
			baseUrl: this.baseUrl,
			contentMinLength: this.contentMinLength,
			interactionDelay: this.interactionDelay,
			loginCredentials: this.session.loginCredentials,
			pageSettleDelay: this.pageSettleDelay,
			readOnly: this.readOnly,
			screenshotDir: this.screenshotDir,
			testBug: this.testBugFlag,
			timeout: this.timeout,
		};
	}

	private get eventCtx(): CrawlEventContext {
		return {
			isLoggedIn: this.session.isLoggedIn,
			loginCredentials: this.session.loginCredentials,
			page: this.session.page,
			results: this.results,
			state: this.state,
		};
	}

	private attach = (page: Page): void => {
		attachPageHandlers(page, () => this.eventCtx);
	};

	private recycle = (): Promise<boolean> => {
		return recycleBrowser(this.session, this.opts, this.attach, this.state);
	};

	// -----------------------------------------------------------------------
	// Lifecycle
	// -----------------------------------------------------------------------

	async init(): Promise<void> {
		console.log('🚀 Launching browser...');
		await launchSession(this.session, this.attach, this.state, this.opts);
	}

	async close(): Promise<void> {
		if (this.session.browser) {
			await this.session.browser.close();
		}
	}

	getResults(): TestResults {
		return this.results;
	}

	async screenshotPreLoginPages(): Promise<void> {
		await screenshotPreLoginPages(this.session, this.results, this.opts, this.state);
	}

	async login(email: string, password: string): Promise<void> {
		await loginSession(this.session, this.results, this.opts, email, password);
	}

	// -----------------------------------------------------------------------
	// Main crawl orchestrator
	// -----------------------------------------------------------------------

	async crawl(): Promise<void> {
		if (!this.session.page) return;
		// Cleanup used to sit at the end of the happy path only, so a crawl that threw part-way — and
		// crawls do throw, which is why `run()` wraps this in a try — left its `__crawltest-dashboard`
		// behind with nothing to remove it later. A finally is the only placement that actually holds.
		try {
			await this.crawlRoutes();
		} finally {
			if (this.session.page) await cleanupTestData(this.session.page, this.state);
			this.reportBlockedWrites();
		}
	}

	/** One line per endpoint the read-only guard refused, so a suppressed write is never silent. */
	private reportBlockedWrites(): void {
		const blocked = summarizeBlockedWrites(this.state);
		if (blocked.length === 0) return;
		console.log(
			`\n🔒 Read-only guard blocked ${String(this.state.blockedWrites.length)} write(s):`,
		);
		for (const line of blocked) console.log(`   ${line}`);
		console.log('   Re-run with --allow-writes to let these through.');
	}

	/**
	 * The routes this crawl visits: the single page, or discovery narrowed by --start-from. Full
	 * discovery that finds nothing, or a --start-from prefix that matches nothing, records a
	 * CRAWL_NO_ROUTES error (noRoutes) and returns no routes, so the crawl fails instead of passing
	 * without visiting a page.
	 */
	private async routesToTest(page: Page): Promise<string[]> {
		if (this.singlePage) {
			this.results.routesDiscovered = 1;
			console.log(`\n📍 Single page mode: testing ${this.singlePage}\n`);
			return [`${this.baseUrl}${this.singlePage}`];
		}
		const routes = await discoverRoutes(page, this.opts, this.seedRoutes, this.maxDepth, () =>
			flushRateLimits(this.readOnly),
		);
		this.results.routesDiscovered = routes.length;
		const prefix = this.startFromRoute;
		const selected = prefix
			? routes.filter((url) => new URL(url).pathname.startsWith(prefix))
			: routes;
		if (selected.length === 0) return this.noRoutes(routes, prefix);
		console.log(
			prefix
				? `\n📍 Discovered ${routes.length} routes, filtered to ${selected.length} starting from "${prefix}"\n`
				: `\n📍 Discovered ${routes.length} routes to test\n`,
		);
		return selected;
	}

	/**
	 * Record why nothing will be visited, as a CRAWL_NO_ROUTES error whose details carry the
	 * discovered count and, whenever --start-from was given, the requested prefix, including when
	 * discovery itself found nothing.
	 */
	private noRoutes(discovered: string[], prefix: null | string): string[] {
		const count = String(discovered.length);
		const message =
			discovered.length === 0
				? `Route discovery found no routes to test${prefix ? `, so none starts with "${prefix}"` : ''}.`
				: `No discovered route starts with "${prefix ?? ''}" (${count} discovered).`;
		this.results.addError('CRAWL_NO_ROUTES', message, {
			discovered: discovered.length,
			...(prefix ? { startFrom: prefix } : {}),
		});
		console.log(`\n❌ ${message}`);
		for (const r of discovered) console.log(`   ${new URL(r).pathname}`);
		return [];
	}

	private async crawlRoutes(): Promise<void> {
		if (!this.session.page) return;

		// Phase 0: Ensure test data exists for parameterized routes (only when logged in)
		if (this.session.isLoggedIn) {
			await ensureTestDashboard(this.session.page, this.state, this.readOnly);
			this.seedRoutes.push(...(await workspaceSettingsRoutes(this.session.page)));
		}

		const routes = await this.routesToTest(this.session.page);
		// Nothing to visit is a failed crawl, recorded by routesToTest, never a silent pass.
		if (routes.length === 0) return;

		// Phase 2: Visit each route with full element testing
		for (const [i, route] of routes.entries()) {
			if (i > 0 && this.state.navigationCount >= BROWSER_RECYCLE_INTERVAL) {
				await this.recycle();
				this.state.navigationCount = 0;
			} else if (this.state.consecutiveScreenshotFailures >= 2) {
				console.log('   ⚠️  Multiple screenshot failures — forcing browser recycle');
				await this.recycle();
				this.state.consecutiveScreenshotFailures = 0;
				this.state.navigationCount = 0;
			}
			await visitRoute(
				this.session,
				this.results,
				this.opts,
				this.state,
				ROOT_DIR,
				route,
				this.recycle,
			);
		}

		// Phase 2b: Test 404 page (if --404 flag is set)
		if (this.test404Flag && this.session.page) {
			await test404Page(this.session.page, this.results, this.opts, this.state, ROOT_DIR);
		}

		// Phase 2c: Test bug report submission (if --bug flag is set)
		if (this.testBugFlag && this.session.page) {
			await testBugReport(this.session.page, this.results, this.opts, this.state, ROOT_DIR);
		}

		// Phase 3: Flush web vitals
		await this.flushWebVitals();
	}

	// -----------------------------------------------------------------------
	// Web Vitals flush
	// -----------------------------------------------------------------------

	private async flushWebVitals(): Promise<void> {
		if (!this.session.page) return;

		try {
			await this.session.page.evaluate(() => {
				document.dispatchEvent(new Event('visibilitychange'));
			});
			await Bun.sleep(500);
		} catch {
			// Page context may have been destroyed after a failed navigation
		}
	}
}
