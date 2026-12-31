/**
 * Route discovery and content assertion for crawltest.
 */
import type { Page } from 'puppeteer';

import type { TestResults } from './crawltest-results';
import type { ContentAssertionEntry, CrawlerOpts } from './crawltest-types';

import { appLinks } from './crawltest-rules';
import { waitForContent } from './crawltest-types';
import { RELEASE_VIEWPORT } from './lib/release-capture.ts';

// ---------------------------------------------------------------------------
// Route discovery — multi-pass link scraping
// ---------------------------------------------------------------------------

export async function discoverRoutes(
	page: Page,
	opts: CrawlerOpts,
	seedRoutes: string[],
	maxDepth: number,
	onFlushRateLimits?: () => void,
): Promise<string[]> {
	const discovered = new Set<string>();
	const shapes = new Set<string>();
	const toVisit: string[] = [];

	console.log('🔍 Discovering routes...');

	for (const route of seedRoutes) {
		const url = `${opts.baseUrl}${route}`;
		addNewLinks([url], discovered, shapes, toVisit);
	}
	if (seedRoutes.length > 0) {
		console.log(`   Seed routes: added ${discovered.size} representative configured routes`);
	}

	const initialLinks = await scrapeInternalLinks(page, opts.baseUrl);
	addNewLinks(initialLinks, discovered, shapes, toVisit);
	console.log(`   Pass 1 (dashboard): found ${discovered.size} routes`);

	let pass = 2;
	while (pass <= maxDepth && toVisit.length > 0) {
		const batch = [...toVisit];
		toVisit.length = 0;

		for (const [batchIdx, url] of batch.entries()) {
			// Flush rate limits periodically to prevent API call exhaustion
			if (batchIdx > 0 && batchIdx % 8 === 0) {
				onFlushRateLimits?.();
			}

			try {
				await page.goto(url, {
					timeout: opts.timeout,
					waitUntil: 'domcontentloaded',
				});
				await waitForContent(page, opts.pageSettleDelay);

				let links = await scrapeInternalLinks(page, opts.baseUrl);
				let newCount = addNewLinks(links, discovered, shapes, toVisit);

				// React.lazy TabLayout components may not have rendered yet.
				// If the page has links (sidebar rendered) but no NEW links,
				// wait for lazy chunks to load and re-scrape.
				if (links.length > 0 && newCount === 0) {
					await Bun.sleep(2000);
					links = await scrapeInternalLinks(page, opts.baseUrl);
					newCount = addNewLinks(links, discovered, shapes, toVisit);
				}
			} catch {
				// Discovery failure is non-fatal
			}
		}
		console.log(`   Pass ${pass}: total ${discovered.size} routes`);
		pass++;
	}

	return Array.from(discovered).sort();
}

/** A route and its filter shape need one real example, not one visit per source record. */
export function representativeRouteShape(href: string): string {
	const url = new URL(href);
	const path = url.pathname.replace(
		/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi,
		':id',
	);
	const filters = [...url.searchParams.entries()]
		.map(([key, value]) => {
			const representative =
				key === 'id' || key.endsWith('Id') || /^\d{4}-\d\d-\d\d(?:T|$)/.test(value)
					? ':value'
					: /^(?:page|pageSize|offset|limit)$/i.test(key) && /^\d+$/.test(value)
						? ':number'
						: value;
			return [key, representative] as const;
		})
		.sort(([a, av], [b, bv]) => a.localeCompare(b) || av.localeCompare(bv));
	return JSON.stringify([path, filters]);
}

function addNewLinks(
	links: string[],
	discovered: Set<string>,
	shapes: Set<string>,
	toVisit: string[],
): number {
	let count = 0;
	for (const href of links) {
		const shape = representativeRouteShape(href);
		if (!shapes.has(shape)) {
			shapes.add(shape);
			discovered.add(href);
			toVisit.push(href);
			count++;
		}
	}
	return count;
}

export async function scrapeInternalLinks(page: Page, baseUrl: string): Promise<string[]> {
	const hrefs = await page.evaluate(() => {
		const links: string[] = [];
		for (const el of document.querySelectorAll('a[href]')) {
			const href = el.getAttribute('href');
			if (!href) continue;
			if (href.startsWith('#') || href.startsWith('javascript:')) continue;

			try {
				links.push(new URL(href, document.baseURI).toString());
			} catch {
				// Not an address
			}
		}
		return links;
	});
	return appLinks(hrefs, baseUrl);
}

// ---------------------------------------------------------------------------
// Content assertion
// ---------------------------------------------------------------------------

export async function assertPageContent(
	page: Page,
	results: TestResults,
	contentMinLength: number,
	url: string,
): Promise<boolean> {
	try {
		await page.waitForFunction(() => document.querySelectorAll('.animate-pulse').length === 0, {
			timeout: 8000,
		});
	} catch {
		// Timeout is acceptable
	}

	const result = await page.evaluate(() => {
		const main = document.querySelector('main');
		const text = main?.innerText ?? document.body.innerText ?? '';
		const hasHeading = !!document.querySelector('h1, h2');
		const isErrorPage = Array.from(document.querySelectorAll('h2')).some((h) =>
			/^something went wrong$/i.test(h.textContent?.trim() ?? ''),
		);
		const is404Page = /\b404\b/.test(text) && /page not found/i.test(text);
		const trimmedLength = text.trim().length;
		return {
			hasContent: trimmedLength > 0,
			hasHeading,
			is404Page,
			isErrorPage,
			textLength: trimmedLength,
			viewport: { height: window.innerHeight, width: window.innerWidth },
		};
	});

	const entry: ContentAssertionEntry = {
		hasContent: result.textLength >= contentMinLength,
		hasHeading: result.hasHeading,
		is404Page: result.is404Page,
		isErrorPage: result.isErrorPage,
		textLength: result.textLength,
		timestamp: new Date().toISOString(),
		url,
		viewport: result.viewport,
	};
	results.addContentAssertion(entry);

	const { height, width } = result.viewport;
	if (height !== RELEASE_VIEWPORT.height || width !== RELEASE_VIEWPORT.width) {
		results.addError(
			'VIEWPORT_ERROR',
			`${url} was shown at ${width}x${height}, not at ${RELEASE_VIEWPORT.width}x${RELEASE_VIEWPORT.height}`,
		);
	}

	if (result.isErrorPage) {
		results.addError('CONTENT_ERROR', `Error page detected at ${url}`);
		console.log(`   ❌ Error page detected`);
		return false;
	}
	if (result.is404Page) {
		results.addError('CONTENT_ERROR', `404 page detected at ${url}`);
		console.log(`   ❌ 404 page detected`);
		return false;
	}
	if (result.textLength < contentMinLength) {
		results.addError(
			'CONTENT_ERROR',
			`Insufficient content at ${url} (${result.textLength} chars, need ${contentMinLength})`,
		);
		console.log(
			`   ❌ Insufficient content (${result.textLength} chars < ${contentMinLength})`,
		);
		return false;
	}
	if (!result.hasHeading) {
		console.log(`   ⚠️  No heading found`);
	}

	console.log(`   ✓ Content OK (${result.textLength} chars)`);
	return true;
}

// ---------------------------------------------------------------------------
// Image dimension assertion
// ---------------------------------------------------------------------------

/**
 * Assert every rendered `<img>` declares explicit dimensions so the browser can
 * reserve layout space before the image loads, preventing Cumulative Layout Shift.
 *
 * A compliant `<img>` satisfies one of:
 * - declares non-empty `width` AND `height` HTML attributes, or
 * - has a non-`auto` computed CSS `aspect-ratio` (covers responsive images that
 *   use `width: 100%; aspect-ratio: x / y` instead of attributes).
 *
 * Per Web Interface Guidelines section 7.1. Any offender fails the crawl via
 * `results.addError('IMG_DIMENSION_ERROR', ...)`.
 */
export async function assertImageDimensions(
	page: Page,
	results: TestResults,
	url: string,
): Promise<boolean> {
	const violations = await page.evaluate(() => {
		const offenders: { outerHtmlSnippet: string; src: string }[] = [];
		for (const img of document.querySelectorAll('img')) {
			const widthAttr = img.getAttribute('width');
			const heightAttr = img.getAttribute('height');
			const hasWidth = widthAttr !== null && widthAttr.trim() !== '';
			const hasHeight = heightAttr !== null && heightAttr.trim() !== '';
			if (hasWidth && hasHeight) continue;

			const computedAspect = getComputedStyle(img).aspectRatio;
			if (computedAspect && computedAspect !== 'auto') continue;

			offenders.push({
				outerHtmlSnippet: img.outerHTML.slice(0, 200),
				src: img.getAttribute('src') ?? '',
			});
		}
		return offenders;
	});

	if (violations.length === 0) return true;

	for (const v of violations) {
		results.addError(
			'IMG_DIMENSION_ERROR',
			`<img> element lacks explicit width/height (and no CSS aspect-ratio) at ${url}`,
			{ outerHtmlSnippet: v.outerHtmlSnippet, src: v.src, url },
		);
		console.log(`   ❌ img missing dimensions: ${v.src || '(no src)'}`);
	}
	return false;
}
