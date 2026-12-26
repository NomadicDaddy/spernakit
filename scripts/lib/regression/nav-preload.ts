/**
 * Pointing at a navigation link, or reaching it by keyboard, loads its page before the click.
 *
 * Losing that breaks nothing a user can name, only makes every click slower, so no other test
 * notices. This case checks the rendered links of all four places that carry them against the built
 * app: the page's own chunk is requested on hover and on focus, while the address stays the same.
 * The links and their pages are read from the running app and from `routes/preload.ts`, so a derived
 * app's own navigation is what gets checked.
 */
import type { Page } from 'puppeteer';

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { StepContext } from './steps.ts';

import { REPO_ROOT } from './instance.ts';

/** A page no navigation link leads to, so none of their chunks is loaded yet. */
const START = '/profile/personal';
const WAIT_MS = 15_000;
/** How long the control waits to see that nothing was requested. */
const QUIET_MS = 750;

type Trigger = 'focusin' | 'mouseover';

interface Surface {
	layoutMode: 'sidebar' | 'topbar';
	links: string;
	name: string;
	/** The button that shows the links, where they are not shown at once. */
	opener?: string;
	width: number;
}

const MAIN = 'nav[aria-label="Main navigation"]';
const TOP_BAR = `header ${MAIN}`;
const SURFACES: readonly Surface[] = [
	{ layoutMode: 'sidebar', links: `${MAIN}:not(header *) a`, name: 'Sidebar', width: 1440 },
	{ layoutMode: 'topbar', links: `${TOP_BAR} > a`, name: 'TopBar', width: 1440 },
	{
		layoutMode: 'topbar',
		links: '[role="menu"] a',
		name: 'TopBarOverflowMenu',
		opener: `${TOP_BAR} button[aria-haspopup="menu"]`,
		width: 1440,
	},
	{
		layoutMode: 'sidebar',
		links: 'nav[aria-label="Mobile navigation"] a',
		name: 'MobileNav',
		opener: 'button[aria-label="Open navigation menu"]',
		width: 390,
	},
];

const PRELOAD_FILE = join(REPO_ROOT, 'frontend', 'src', 'routes', 'preload.ts');

/** Each path `preloadRoute` knows, with the name its page's chunk starts with. */
export function preloadedPages(source = readFileSync(PRELOAD_FILE, 'utf8')): Map<string, string> {
	const entries = source.matchAll(/'(\/[^']*)': \(\) => import\('[^']*\/([^'/]+)'\)/gu);
	return new Map([...entries].map(([, path = '', chunk = '']) => [path, chunk]));
}

/** How often `preloadRoute` starts the loader when one path is asked for three times. */
export async function loadsPerPath(
	path: string,
	source = readFileSync(PRELOAD_FILE, 'utf8'),
): Promise<number> {
	const counted = source.replaceAll(/\bimport\('/gu, "globalThis.__countLoad('");
	const code = new Bun.Transpiler({ loader: 'ts' }).transformSync(counted);
	const asked: string[] = [];
	const scope = globalThis as { __countLoad?: (page: string) => Promise<void> };
	scope.__countLoad = (page) => Promise.resolve(void asked.push(page));
	try {
		const module = (await import(
			`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`
		)) as { preloadRoute: (to: string) => void };
		for (let time = 0; time < 3; time += 1) module.preloadRoute(path);
		return asked.length;
	} finally {
		delete scope.__countLoad;
	}
}

/** The loader starts once for a path, and a copy without the check that sees to it does not pass. */
async function checkOneLoad(path: string): Promise<void> {
	const loads = await loadsPerPath(path);
	if (loads !== 1)
		throw new Error(`preloadRoute loaded ${path} ${String(loads)} times, not once.`);
	const source = readFileSync(PRELOAD_FILE, 'utf8');
	const unchecked = source.replace(/^\tif \(preloadedRoutes\.has\(path\)\) return;$/mu, '');
	if ((await loadsPerPath(path, unchecked)) !== 3) {
		throw new Error('the count of loads does not notice a preloadRoute that repeats itself.');
	}
}

/** Save the user's layout as Preferences does: the server's answer decides it on every load. */
async function saveLayout(page: Page, layoutMode: Surface['layoutMode']): Promise<void> {
	const status = await page.evaluate(async (mode: string) => {
		const me = await fetch('/api/v1/auth/me');
		const csrf = me.headers.get('X-CSRF-Token') ?? '';
		const saved = await fetch('/api/v1/settings/user', {
			body: JSON.stringify({ layoutMode: mode }),
			headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
			method: 'PUT',
		});
		return saved.status;
	}, layoutMode);
	if (status !== 200)
		throw new Error(`saving the ${layoutMode} layout answered ${String(status)}.`);
}

/** The start page in this surface's layout, freshly loaded, with its links on show. */
async function open({ origin, page }: StepContext, surface: Surface): Promise<void> {
	await saveLayout(page, surface.layoutMode);
	await page.setViewport({ height: 900, width: surface.width });
	await page.goto(`${origin}${START}`, { timeout: WAIT_MS * 2, waitUntil: 'networkidle2' });
	if (surface.opener !== undefined) {
		await page.waitForSelector(surface.opener, { timeout: WAIT_MS, visible: true });
		await page.$eval(surface.opener, (button) => (button as HTMLElement).click());
	}
	await page.waitForSelector(surface.links, { timeout: WAIT_MS, visible: true });
}

/** Whether the page has asked for this chunk, waiting for it up to `timeout`. */
async function isRequested(page: Page, chunk: string, timeout: number): Promise<boolean> {
	const deadline = Date.now() + timeout;
	for (;;) {
		const found = await page.evaluate(
			(start: string) =>
				performance.getEntriesByType('resource').some(({ name }) => name.includes(start)),
			`/assets/${chunk}-`,
		);
		if (found || Date.now() >= deadline) return found;
		await Bun.sleep(50);
	}
}

/** The first shown link whose page can be preloaded and isn't loaded yet. */
async function pickLink(
	page: Page,
	surface: Surface,
	pages: Map<string, string>,
): Promise<{ chunk: string; path: string }> {
	const paths = await page.$$eval(surface.links, (links) =>
		links.map((link) => link.getAttribute('href') ?? ''),
	);
	for (const path of paths) {
		const chunk = pages.get(path);
		if (chunk !== undefined && !(await isRequested(page, chunk, 0))) return { chunk, path };
	}
	throw new Error(`${surface.name} shows no link that preloads a page: ${paths.join(', ')}.`);
}

/** Move the mouse onto the link, or the focus, the way React hears about either. */
async function trigger(page: Page, selector: string, how: Trigger): Promise<void> {
	await page.$eval(
		selector,
		(link, event) => {
			if (event === 'focusin') (link as HTMLElement).focus();
			else link.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
		},
		how,
	);
}

/** Keep the event from the app, as if the link had no handler for it. */
async function silence(page: Page, how: Trigger): Promise<void> {
	await page.evaluate((event) => {
		window.addEventListener(event, (heard) => heard.stopImmediatePropagation(), true);
	}, how);
}

async function checkTrigger(
	ctx: StepContext,
	{ how, pages, surface }: { how: Trigger; pages: Map<string, string>; surface: Surface },
): Promise<void> {
	const { page } = ctx;
	const what = `${surface.name} on ${how === 'focusin' ? 'focus' : 'hover'}`;
	await open(ctx, surface);
	const { chunk, path } = await pickLink(page, surface, pages);
	const link = `${surface.links}[href="${path}"]`;
	await trigger(page, link, how);
	if (!(await isRequested(page, chunk, WAIT_MS))) {
		throw new Error(`${what} did not load the page of ${path} (${chunk}).`);
	}
	const at = new URL(page.url()).pathname;
	if (at !== START) throw new Error(`${what} left for ${at} before any click.`);
}

/** Without the handler the check must fail; otherwise it proves nothing. */
async function checkControl(
	ctx: StepContext,
	{ how, pages }: { how: Trigger; pages: Map<string, string> },
): Promise<void> {
	const surface = SURFACES[0] as Surface;
	await open(ctx, surface);
	const { chunk, path } = await pickLink(ctx.page, surface, pages);
	await silence(ctx.page, how);
	await trigger(ctx.page, `${surface.links}[href="${path}"]`, how);
	if (await isRequested(ctx.page, chunk, QUIET_MS)) {
		throw new Error(`${path} was loaded although its ${how} never reached the link.`);
	}
}

/** Every navigation surface, by hover and by focus, each on a fresh page. */
export async function playNavPreload(ctx: StepContext): Promise<void> {
	const pages = preloadedPages();
	const [first] = pages.keys();
	if (first === undefined) throw new Error('routes/preload.ts names no page.');
	await checkOneLoad(first);
	await ctx.signIn();
	// A page in the background gets no focus events.
	await ctx.page.emulateFocusedPage(true);
	for (const how of ['mouseover', 'focusin'] as const) {
		for (const surface of SURFACES) await checkTrigger(ctx, { how, pages, surface });
		await checkControl(ctx, { how, pages });
	}
}
