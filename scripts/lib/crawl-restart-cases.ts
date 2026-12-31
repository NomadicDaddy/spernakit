/** How a crawl goes on after it has replaced its browser, against a small site with a sign-in. */
import type { CrawlSession } from '../crawltest-session.ts';
import type { CrawlerOpts, CrawlerState } from '../crawltest-types.ts';

import { recycleBrowser } from '../crawltest-session.ts';

const FORM = `<!doctype html><title>x</title><main><form><input id="username"><input id="password">
<button type="submit">Sign in</button></form></main><script>
document.querySelector('form').onsubmit = async (event) => {
	event.preventDefault();
	await fetch('/api/v1/auth/login', { method: 'POST' });
	location.href = '/dashboard';
};</script>`;

export async function checkRestart(
	session: CrawlSession,
	opts: CrawlerOpts,
	state: CrawlerState,
	assert: (condition: boolean, message: string) => void,
): Promise<void> {
	let signIns = 0;
	const site = Bun.serve({
		fetch: (request) => {
			const { pathname } = new URL(request.url);
			if (pathname === '/api/v1/auth/login') {
				signIns++;
				return new Response('{}', {
					headers: { 'set-cookie': 'session=1; HttpOnly; Path=/' },
				});
			}
			const isSignedIn = request.headers.get('cookie')?.includes('session=1') ?? false;
			if (pathname === '/dashboard' && !isSignedIn) return Response.redirect('/login', 302);
			const page =
				pathname === '/login' ? FORM : `<main>${'Some content. '.repeat(12)}</main>`;
			return new Response(page, { headers: { 'content-type': 'text/html' } });
		},
		port: 0,
	});
	const own = { ...opts, baseUrl: `http://127.0.0.1:${String(site.port)}` };
	session.loginCredentials = { email: 'someone', password: 'a-password' };
	const restart = async (): Promise<string> => {
		const isBack = await recycleBrowser(session, own, () => {}, state);
		return isBack && session.page ? new URL(session.page.url()).pathname : 'nowhere';
	};
	try {
		assert((await restart()) === '/dashboard', 'without a session, the crawl signs in');
		assert(signIns === 1, `and does so once: ${String(signIns)}`);
		assert((await restart()) === '/dashboard', 'with a session, it comes back');
		assert(signIns === 1, `without another sign-in: ${String(signIns)}`);
	} finally {
		session.loginCredentials = null;
		await site.stop(true);
	}
}
