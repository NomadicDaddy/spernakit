/** Web Vitals of a crawl against a dev build, where the page prints them to its console. */
import type { Page } from 'puppeteer';

import type { TestResults } from './crawltest-results';

const LCP_TIMEOUT_MS = 5000;
const POLL_MS = 100;

/**
 * Wait for the page's LCP. The browser settles it at the first real input, so press a key that does
 * nothing. A page that reports none is no error: the analysis says how many pages did.
 */
export async function captureLcp(page: Page, results: TestResults): Promise<void> {
	const before = countLcp(results);
	await page.keyboard.press('Shift');
	const deadline = Date.now() + LCP_TIMEOUT_MS;
	while (countLcp(results) === before && Date.now() < deadline) await Bun.sleep(POLL_MS);
}

function countLcp(results: TestResults): number {
	return results.webVitals.filter((entry) => entry.name === 'LCP').length;
}
