/**
 * What the crawl accepts as correct: which redirects a page may answer with, which 401 and 404
 * are no fault, and which links belong to the app.
 */
import { AUTH_PATH_PATTERNS } from './crawltest-types';

/** Redirects to another part of the app. An app starts at `/` or at `/dashboard`. */
const EXPECTED_REDIRECTS: readonly { from: string; to: RegExp }[] = [
	{ from: '/', to: /^\/dashboard$/ },
	{ from: '/dashboard', to: /^\/$/ },
	{ from: '/admin', to: /^\/settings(?:\/|$)/ },
];

const SIGN_IN_REQUEST = /^\/api\/v\d+\/auth\/(?:login|me|refresh)$/;

function withoutTrailingSlash(pathname: string): string {
	return pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
}

/**
 * Whether a page may end where it did: at itself, whatever its query, at a page below it
 * (`/settings` opens its first tab, `/settings/application`), or as EXPECTED_REDIRECTS says.
 */
export function isExpectedLanding(requestedUrl: string, finalUrl: string): boolean {
	const requested = new URL(requestedUrl);
	const final = new URL(finalUrl);
	if (requested.origin !== final.origin) return false;
	const from = withoutTrailingSlash(requested.pathname);
	const to = withoutTrailingSlash(final.pathname);
	if (from === to) return true;
	if (from !== '/' && to.startsWith(`${from}/`)) return true;
	return EXPECTED_REDIRECTS.some((redirect) => redirect.from === from && redirect.to.test(to));
}

/** Whether two addresses show the same page of the same site, whatever their query. */
export function isSamePage(first: string, second: string): boolean {
	const a = new URL(first);
	const b = new URL(second);
	return a.origin === b.origin && a.pathname === b.pathname;
}

/** Whether a 404 answers the part of the address that the crawl made up. */
export function isExpected404(url: string, madeUp: null | string): boolean {
	if (madeUp === null) return false;
	const { pathname, searchParams } = new URL(url);
	return pathname.split('/').includes(madeUp) || [...searchParams.values()].includes(madeUp);
}

/** Whether the request is one that answers 401 while a session is being checked or renewed. */
export function isSignInRequest(url: string): boolean {
	return SIGN_IN_REQUEST.test(new URL(url).pathname);
}

/** The links that lead to a page of the app itself, without the pages a signed-in user can't use. */
export function appLinks(urls: string[], baseUrl: string): string[] {
	const { origin } = new URL(baseUrl);
	return urls.filter((value) => {
		const url = new URL(value);
		return url.origin === origin && !AUTH_PATH_PATTERNS.some((p) => p.test(url.pathname));
	});
}
