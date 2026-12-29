import type { Dialog, Page } from 'puppeteer';

const RETRY_MS = 100;

interface LoadLimits {
	/** How long a page may go on asking before it is left. */
	askingMs: number;
	/** How long one load may take. */
	loadMs: number;
}

/**
 * Load an address in the suite's page, for the `goto` step.
 *
 * The router changes the URL before the old page is gone. A form that was just left without saving
 * can still make the browser ask "Leave site?" in that moment, and with nobody to answer, the load
 * ran out of time. The question is answered with "stay" and the load tried again until the old page
 * is gone; a load that needed more than one try is printed. A page that goes on asking fails by name.
 * It is never answered with "leave", because then a form that asks with nothing unsaved in it would
 * pass. Any other dialog, such as an alert, fails with its text.
 *
 * @param page - The suite's page
 * @param url - The full address
 * @param limits - The two time limits
 * @throws When the page goes on asking or opens another dialog, or with the load's own error
 */
async function loadPage(
	page: Pick<Page, 'goto' | 'off' | 'on'>,
	url: string,
	{ askingMs, loadMs }: LoadLimits,
): Promise<void> {
	const path = new URL(url).pathname;
	const start = Date.now();
	const others: string[] = [];
	let questions = 0;
	function stay(dialog: Dialog): void {
		if (dialog.type() === 'beforeunload') questions += 1;
		else others.push(`${dialog.type()} "${dialog.message()}"`);
		dialog.dismiss().catch(() => undefined);
	}
	page.on('dialog', stay);
	try {
		for (;;) {
			const before = questions;
			try {
				await page.goto(url, { timeout: loadMs, waitUntil: 'networkidle2' });
			} catch (err) {
				if (questions === before && others.length === 0) throw err;
			}
			if (others.length > 0) throw new Error(`${path} opened ${others.join(', ')}.`);
			const waited = Date.now() - start;
			if (questions === before) {
				if (questions > 0) {
					console.log(
						`   ${path} loaded after ${waited} ms: the old page asked ${questions} time(s) first.`,
					);
				}
				return;
			}
			if (waited >= askingMs) {
				throw new Error(
					`the page goes on asking before it is left for ${path}; something in it counts as unsaved.`,
				);
			}
			await Bun.sleep(RETRY_MS);
		}
	} finally {
		page.off('dialog', stay);
	}
}

export { loadPage };
