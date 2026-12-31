/**
 * A shared dashboard that is open disappears once its link has ended.
 *
 * The page asks again when its window gets the focus back. The answer is then a 404, but the data of
 * the last good answer is still there, so a page that goes by its data shows the dashboard on. An
 * application without dashboards, or with sharing turned off, has no such page: the case is left
 * out, and the run says so.
 */
import type { Page } from 'puppeteer';

import type { StepContext } from './steps.ts';

import { ask } from './ask.ts';

const WAIT_MS = 15_000;
/** Longer than the page takes its data for fresh, so that getting the focus back asks again. */
const AWAY_MS = 60 * 60 * 1000;
const NAME = 'Shared until it ends';
const DEAD_LINK = 'This link doesn’t work';

/** Come back to the window after a long time, and wait for the page's new question. */
async function comeBack(page: Page, token: string): Promise<number> {
	const asked = page.waitForResponse(
		(response) => response.url().endsWith(`/dashboards/shared/${token}`),
		{ timeout: WAIT_MS },
	);
	await page.evaluate((away: number) => {
		const now = Date.now.bind(Date);
		Date.now = () => now() + away;
		document.dispatchEvent(new Event('visibilitychange', { bubbles: true }));
	}, AWAY_MS);
	return (await asked).status();
}

/** Wait until the page shows `text`. */
async function shows(page: Page, text: string, when: string): Promise<void> {
	try {
		await page.waitForFunction(
			(wanted: string) => document.body.innerText.includes(wanted),
			{ timeout: WAIT_MS },
			text,
		);
	} catch {
		throw new Error(`${when}, the page doesn't show "${text}".`);
	}
}

/** Share a new dashboard. Null when dashboards (404) or their sharing (403) are turned off. */
async function share(page: Page): Promise<{ id: number; token: string } | null> {
	const created = await ask(page, 'POST', '/dashboards', { name: NAME });
	if (created.status === 404) return null;
	if (created.status !== 201)
		throw new Error(`creating a dashboard answered ${String(created.status)}.`);
	const { id } = created.data as { id: number };
	const shared = await ask(page, 'POST', `/dashboards/${String(id)}/share`, {});
	if (shared.status === 403) return null;
	if (shared.status !== 200)
		throw new Error(`sharing a dashboard answered ${String(shared.status)}.`);
	return { id, token: (shared.data as { shareToken: string }).shareToken };
}

/** Share a dashboard, open its link, end the sharing and come back to the page. */
export async function playEndedShare(ctx: StepContext): Promise<void> {
	const { origin, page } = ctx;
	await ctx.signIn();
	const shared = await share(page);
	if (shared === null) {
		console.log('   ended-share is left out: this application shares no dashboards');
		return;
	}
	const { id, token } = shared;
	await page.goto(`${origin}/dashboards/shared/${token}`, {
		timeout: WAIT_MS * 2,
		waitUntil: 'networkidle2',
	});
	await shows(page, NAME, 'while it is shared');
	// The control: coming back alone changes nothing.
	const still = await comeBack(page, token);
	if (still !== 200) throw new Error(`the shared dashboard answered ${String(still)}.`);
	await shows(page, NAME, 'after coming back to it');

	const ended = await ask(page, 'DELETE', `/dashboards/${String(id)}/share`);
	if (ended.status !== 200)
		throw new Error(`ending the sharing answered ${String(ended.status)}.`);
	const gone = await comeBack(page, token);
	if (gone !== 404) throw new Error(`the ended link answered ${String(gone)}, not 404.`);
	await shows(page, DEAD_LINK, 'after its sharing has ended');
	const left = await page.evaluate(() => ({
		messages: document.querySelectorAll('[data-sonner-toast]').length,
		text: document.body.innerText,
	}));
	if (left.text.includes(NAME)) throw new Error('the ended link still shows its dashboard.');
	if (left.messages > 0) throw new Error('a second message repeats what the page says.');
}
