/**
 * The pages a visitor reaches without signing in, each opened before the crawl signs in and without
 * the token its link would carry. A page that needs one must show its own message or lead to the
 * sign-in page.
 */
import type { TestResults } from './crawltest-results';
import type { CrawlSession } from './crawltest-session';
import type { CrawlerOpts, CrawlerState } from './crawltest-types';

import { PUBLIC_PATHS } from '../frontend/src/routes/publicPaths.ts';
import { assertPageContent } from './crawltest-discovery';
import { isSamePage } from './crawltest-rules';
import { screenshotPage } from './crawltest-screenshots';
import { waitForContent } from './crawltest-types';
import { captureLcp } from './crawltest-vitals';

/** Pages in the middle of signing in: without its token, each leads to the sign-in page. */
const LEADS_TO_LOGIN: readonly string[] = [
	PUBLIC_PATHS.authCallback,
	PUBLIC_PATHS.changePassword,
	PUBLIC_PATHS.mfaVerify,
];

const MADE_UP = 'invalid-token';

export async function visitPublicPages(
	session: CrawlSession,
	results: TestResults,
	opts: CrawlerOpts,
	state: CrawlerState,
	rootDir: string,
): Promise<void> {
	if (!session.page) return;
	console.log('🚪 Visiting the public pages...');

	for (const path of Object.values(PUBLIC_PATHS)) {
		const url = `${opts.baseUrl}${path.replace(/:\w+/g, MADE_UP)}`;
		const expected = LEADS_TO_LOGIN.includes(path)
			? `${opts.baseUrl}${PUBLIC_PATHS.login}`
			: url;
		console.log(`\n📄 Testing: ${url}`);
		// The answer to a link that doesn't exist is a 404, and the page is there to show it.
		state.expected404 = path.includes(':') ? MADE_UP : null;
		try {
			await session.page.goto(url, { timeout: opts.timeout, waitUntil: 'networkidle2' });
			await waitForContent(session.page, opts.pageSettleDelay);
			const finalUrl = session.page.url();
			if (!isSamePage(finalUrl, expected)) {
				results.addError(
					'REDIRECT_ERROR',
					`${url} ended at ${finalUrl}, not at ${expected}`,
				);
				console.log(`   ❌ Ended at ${finalUrl}, not at ${expected}`);
				continue;
			}
			results.visitedUrls.add(finalUrl);
			await assertPageContent(session.page, results, opts.contentMinLength, finalUrl);
			if (opts.capturesVitals) await captureLcp(session.page, results);
			if (finalUrl !== url) continue;
			const image = await screenshotPage(session.page, results, opts, state, rootDir, url);
			if (image) console.log(`   📸 Screenshot: ${image}`);
		} catch (err: unknown) {
			const message = err instanceof Error ? err.message : String(err);
			results.addError('VISIT_ERROR', message, { url });
			console.log(`   ❌ Error visiting: ${message}`);
		} finally {
			state.expected404 = null;
		}
	}
}
