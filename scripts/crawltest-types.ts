/**
 * Type definitions and constants for crawltest.
 */
import type { Page } from 'puppeteer';

// ---------------------------------------------------------------------------
// Skip patterns — destructive or state-changing actions the crawler must avoid
// ---------------------------------------------------------------------------

/**
 * Number of routes to test before recycling the browser instance.
 * Puppeteer's CDP connection degrades after ~60+ routes of interaction testing
 * due to accumulated execution contexts, event listeners, and stale DOM refs.
 */
export const BROWSER_RECYCLE_INTERVAL = 15;

/**
 * Labels the crawl refuses to click.
 *
 * This is a *courtesy* filter, not the safety mechanism: it keeps the crawl from wasting its time on
 * controls whose whole purpose is to change something, and from tripping confirmation flows it would
 * then have to answer. It cannot be relied on to protect data — it matches visible text, so an
 * icon-only button with no accessible name slips past every entry here. Refusing writes is
 * crawltest-writeguard.ts's job, at the network layer, where the HTTP method is a fact rather than
 * a guess.
 */
export const SKIP_PATTERNS: RegExp[] = [
	/^logout$/i,
	/^sign.?out$/i,
	/^delete/i,
	/^remove/i,
	/^destroy/i,
	/^revoke/i,
	/^deactivate/i,
	/^disable/i,
	/^save/i,
	/^submit/i,
	/^create/i,
	/^update/i,
	/^send/i,
	/^import/i,
	/^export/i,
	/^mark all/i,
	/^confirm/i,
	/^apply/i,
	/^change password/i,
	/^generate/i,
	/^upload/i,
	/^new dashboard/i,
	/^from template/i,
	/^add widget/i,
	/^share/i,
	/^rename/i,
	/^acknowledge/i,
	/^resolve/i,
	/^cleanup/i,
	/^trigger/i,
	/\d+ widgets?$/i,
];

export const AUTH_PATH_PATTERNS: RegExp[] = [
	/^\/login/,
	/^\/forgot-password/,
	/^\/reset-password/,
	/^\/auth\//,
];

// ---------------------------------------------------------------------------
// Type definitions
// ---------------------------------------------------------------------------

export interface ErrorEntry {
	details: Record<string, unknown>;
	message: string;
	timestamp: string;
	type: string;
}

export interface ConsoleErrorEntry {
	message: string;
	timestamp: string;
	url: string;
}

export interface ConsoleWarningEntry {
	message: string;
	timestamp: string;
	url: string;
}

/**
 * Warning patterns from third-party libraries and browser internals that are
 * not actionable by app code. Matched against the console message text.
 */
export const IGNORED_WARNING_PATTERNS: RegExp[] = [
	/installHook\.js/i,
	/Download the React DevTools/i,
	/React does not recognize the .* prop/i,
	/Cannot update a component .* while rendering a different component/i,
	/findDOMNode is deprecated/i,
	/componentWillMount has been renamed/i,
	/componentWillReceiveProps has been renamed/i,
	/componentWillUpdate has been renamed/i,
	/Each child in a list should have a unique "key" prop/i,
	/browser\.runtime\.connect/i,
	/Extension context invalidated/i,
	/chrome-extension:\/\//i,
	/moz-extension:\/\//i,
	/WebSocket is closed before the connection is established/i,
];

export interface NetworkErrorEntry {
	status: number | string;
	statusText: string;
	timestamp: string;
	url: string;
}

export interface ClickedElementEntry {
	action: string;
	error: null | string;
	selector: string;
	success: boolean;
	timestamp: string;
	url: string;
}

export interface WebVitalEntry {
	name: string;
	navigationType: string;
	rating: string;
	timestamp: string;
	url: string;
	value: number;
}

export interface ContentAssertionEntry {
	hasContent: boolean;
	hasHeading: boolean;
	is404Page: boolean;
	isErrorPage: boolean;
	textLength: number;
	timestamp: string;
	url: string;
	/** The size the page was really shown at, read from the page. */
	viewport: { height: number; width: number };
}

export type InteractionType = 'button' | 'dialog-trigger' | 'link' | 'select' | 'switch';

export interface InteractiveElement {
	ariaLabel?: string | undefined;
	elementId?: string | undefined;
	href?: string | undefined;
	index: number;
	text: string;
	type: InteractionType;
}

export interface ReportSummary {
	consoleErrors: number;
	consoleWarnings: number;
	contentAssertions: number;
	contentFailures: number;
	dialogsTested: number;
	duration: string;
	elementsClicked: number;
	failedClicks: number;
	networkErrors: number;
	routesDiscovered: number;
	screenshotsTaken: number;
	selectsTested: number;
	success: boolean;
	switchesTested: number;
	totalErrors: number;
	urlsVisited: number;
	webVitalsCount: number;
}

export interface CrawlReport {
	clickedElements: ClickedElementEntry[];
	consoleErrors: ConsoleErrorEntry[];
	consoleWarnings: ConsoleWarningEntry[];
	contentAssertions: ContentAssertionEntry[];
	errors: ErrorEntry[];
	networkErrors: NetworkErrorEntry[];
	/** Which build the Web Vitals below were measured against. Set by crawltest.ts. */
	servedBuild?: 'dev' | 'production';
	summary: ReportSummary;
	/** The pages that were shown, by the address each ended at. */
	visitedUrls: string[];
	webVitals: WebVitalEntry[];
}

export interface CrawlerOptions {
	/** The served build prints its Web Vitals, so wait for each page's. Only a dev build does. */
	capturesVitals?: boolean;
	contentMinLength?: number;
	interactionDelay?: number;
	maxDepth?: number;
	page?: null | string;
	pageSettleDelay?: number;
	/** Default true. When false the crawl may change data — see crawltest-writeguard.ts. */
	readOnly?: boolean;
	screenshotDir?: null | string;
	seedRoutes?: string[];
	startFrom?: null | string;
	test404?: boolean;
	testBug?: boolean;
	timeout?: number;
}

// ---------------------------------------------------------------------------
// Shared context for extracted modules
// ---------------------------------------------------------------------------

export interface CrawlerOpts {
	baseUrl: string;
	capturesVitals: boolean;
	contentMinLength: number;
	interactionDelay: number;
	loginCredentials: { email: string; password: string } | null;
	pageSettleDelay: number;
	readOnly: boolean;
	screenshotDir: null | string;
	/** `--bug`. The read-only guard lets the bug-report POST through when this is set. */
	testBug: boolean;
	timeout: number;
}

export interface BlockedWriteEntry {
	method: string;
	pathname: string;
	timestamp: string;
}

export interface CrawlerState {
	/** Writes the read-only guard refused, for the end-of-run summary. Empty with --allow-writes. */
	blockedWrites: BlockedWriteEntry[];
	cleaningUp: boolean;
	consecutiveScreenshotFailures: number;
	createdTestDashboardId: null | number;
	csrfToken: null | string;
	/** The made-up page on show. Only it and the request for its data may answer 404. */
	expected404: null | string;
	navigationCount: number;
	/** The browser is being replaced and signs in again, so any request may answer 401. */
	recycling: boolean;
	screenshotDirCreated: boolean;
}

// ---------------------------------------------------------------------------
// Shared utility functions
// ---------------------------------------------------------------------------

export async function waitForContent(page: Page, settleDelay: number): Promise<void> {
	await Bun.sleep(settleDelay);
	try {
		// Wait for meaningful content beyond layout chrome (headers + nav tabs ≈ 100 chars).
		// Falls back after 5s — pages with no data may genuinely have sparse content.
		await page.waitForFunction(
			() => {
				const main = document.querySelector('main');
				const text = (main ?? document.body).innerText ?? '';
				const len = text.trim().length;
				// Accept >100 chars (past layout header) OR no loading skeletons visible
				if (len > 100) return true;
				const hasSkeletons =
					document.querySelector('[class*="skeleton"], [class*="Skeleton"]') !== null;
				return len > 10 && !hasSkeletons;
			},
			{ timeout: 5000 },
		);
	} catch {
		// Timeout is acceptable — page may genuinely have sparse content
	}
}

/** Whether the page is the app's own sign-in page; another site may have a `/login`, too. */
export function isOnLoginPage(page: Page, baseUrl: string): boolean {
	const { origin, pathname } = new URL(page.url());
	return origin === new URL(baseUrl).origin && pathname === '/login';
}
