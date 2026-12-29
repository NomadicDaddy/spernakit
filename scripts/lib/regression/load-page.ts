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
 * is gone. A page that goes on asking fails by name. It is never answered with "leave", because then
 * a form that asks with nothing unsaved in it would pass.
 *
 * @param page - The suite's page
 * @param url - The full address
 * @param limits - The two time limits
 * @throws When the page goes on asking, or with the load's own error
 */
async function loadPage(
	page: Pick<Page, 'goto' | 'off' | 'on'>,
	url: string,
	{ askingMs, loadMs }: LoadLimits,
): Promise<void> {
	const deadline = Date.now() + askingMs;
	let questions = 0;
	function stay(dialog: Dialog): void {
		if (dialog.type() === 'beforeunload') questions += 1;
		dialog.dismiss().catch(() => undefined);
	}
	page.on('dialog', stay);
	try {
		for (;;) {
			const before = questions;
			try {
				await page.goto(url, { timeout: loadMs, waitUntil: 'networkidle2' });
				return;
			} catch (err) {
				if (questions === before) throw err;
			}
			if (Date.now() >= deadline) {
				throw new Error(
					`the page goes on asking before it is left for ${new URL(url).pathname}; something in it counts as unsaved.`,
				);
			}
			await Bun.sleep(RETRY_MS);
		}
	} finally {
		page.off('dialog', stay);
	}
}

export { loadPage };
