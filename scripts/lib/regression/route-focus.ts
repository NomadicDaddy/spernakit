/**
 * Loading a page moves no focus, and changing the page moves it to the main region once.
 *
 * `/settings`, `/profile` and a workspace's settings only lead on to their first tab. That redirect
 * was once taken for a change of page: opening the address moved the focus to the main region, which
 * drew a frame around the whole page, and coming from another page moved it twice. This case counts
 * every call that focuses the main region, because a second one moves nothing that could be seen.
 */
import type { Page } from 'puppeteer';

import type { StepContext } from './steps.ts';

const WAIT_MS = 15_000;
/** How long a page may still move the focus after it is shown. */
const SETTLE_MS = 500;

/** Addresses that lead on to another one. Workspace 1 is the one the seed creates. */
const REDIRECTS = ['/', '/admin', '/settings', '/profile', '/workspaces/1/settings'] as const;

interface Shown {
	focused: string;
	/** How often the main region was given the focus since the count last began. */
	moves: number;
	path: string;
	title: string;
}

/** Count the focus calls on the main region, in every document this page loads from now on. */
async function countMoves(page: Page): Promise<void> {
	await page.evaluateOnNewDocument(() => {
		const scope = globalThis as { __mainFocusCalls?: number };
		scope.__mainFocusCalls = 0;
		// Called with its element below, as the browser would.
		// eslint-disable-next-line @typescript-eslint/unbound-method
		const focus = HTMLElement.prototype.focus;
		HTMLElement.prototype.focus = function counted(this: HTMLElement, options?: FocusOptions) {
			if (this.id === 'main-content')
				scope.__mainFocusCalls = (scope.__mainFocusCalls ?? 0) + 1;
			focus.call(this, options);
		};
	});
}

/** What the page shows once it has left `from`, has a heading, and has had time to settle. */
async function shownAfter(page: Page, from: string): Promise<Shown> {
	try {
		await page.waitForFunction(
			(left: string) =>
				location.pathname !== left && document.querySelector('#main-content h1') !== null,
			{ timeout: WAIT_MS },
			from,
		);
	} catch {
		throw new Error(`${from} led nowhere: the page is on ${new URL(page.url()).pathname}.`);
	}
	await Bun.sleep(SETTLE_MS);
	return page.evaluate(() => ({
		focused: document.activeElement?.id ?? '',
		moves: (globalThis as { __mainFocusCalls?: number }).__mainFocusCalls ?? -1,
		path: location.pathname,
		title: document.title,
	}));
}

/** Follow a link by keyboard: focus it and let it be activated, with the count at zero. */
async function follow(page: Page, to: string): Promise<void> {
	const link = `a[href="${to}"]`;
	await page.waitForSelector(link, { timeout: WAIT_MS, visible: true });
	await page.$eval(link, (found) => {
		(globalThis as { __mainFocusCalls?: number }).__mainFocusCalls = 0;
		(found as HTMLElement).focus();
		(found as HTMLElement).click();
	});
}

/** Opened by its address, a redirect ends elsewhere, names that page, and moves no focus. */
async function checkFirstLoad({ origin, page }: StepContext, address: string): Promise<void> {
	await page.goto(`${origin}${address}`, { timeout: WAIT_MS * 2, waitUntil: 'networkidle2' });
	const led = await shownAfter(page, address);
	if (led.moves !== 0 || led.focused === 'main-content') {
		throw new Error(`opening ${address} moved the focus ${String(led.moves)} time(s).`);
	}
	await page.goto(`${origin}${led.path}`, { timeout: WAIT_MS * 2, waitUntil: 'networkidle2' });
	const direct = await shownAfter(page, '');
	if (led.title !== direct.title) {
		throw new Error(`${address} is titled "${led.title}", but ${led.path} "${direct.title}".`);
	}
}

/** A change of page moves the focus to the main region, once. */
async function checkChange(page: Page, to: string): Promise<void> {
	const from = new URL(page.url()).pathname;
	await follow(page, to);
	// On a busy machine the page comes late. When no move comes at all, the check below says so.
	await page
		.waitForFunction(
			() => ((globalThis as { __mainFocusCalls?: number }).__mainFocusCalls ?? 0) > 0,
			{ timeout: WAIT_MS },
		)
		.catch(() => undefined);
	const { focused, moves } = await shownAfter(page, from);
	if (moves !== 1 || focused !== 'main-content') {
		throw new Error(
			`going from ${from} to ${to} moved the focus ${String(moves)} time(s), and it is on "${focused}".`,
		);
	}
}

/** The redirects by their address, then two changes of page by keyboard. */
export async function playRouteFocus(ctx: StepContext): Promise<void> {
	const { origin, page } = ctx;
	await ctx.signIn();
	await page.emulateFocusedPage(true);
	await countMoves(page);
	for (const address of REDIRECTS) await checkFirstLoad(ctx, address);

	const load = { timeout: WAIT_MS * 2, waitUntil: 'networkidle2' } as const;
	await page.goto(`${origin}/settings/users`, load);
	await checkChange(page, '/settings/roles');
	await page.goto(`${origin}/dashboard`, load);
	await checkChange(page, '/settings');
}
