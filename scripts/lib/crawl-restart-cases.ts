/**
 * How a crawl goes on after it has replaced its browser. The small site signs in as the app does: the
 * tab remembers that somebody is signed in, the server decides, and the page leads to the sign-in
 * form itself, a while after it has loaded.
 */
import type { CrawlSession } from '../crawltest-session.ts';
import type { CrawlerOpts, CrawlerState } from '../crawltest-types.ts';

import { recycleBrowser } from '../crawltest-session.ts';

const APP = `<!doctype html><title>x</title><div id="root"></div><script>
const root = document.querySelector('#root');
function showForm() {
	history.replaceState(null, '', '/login');
	root.innerHTML = '<main><form><input id="username"><input id="password">' +
		'<button type="submit">Sign in</button></form></main>';
	document.querySelector('form').onsubmit = async (event) => {
		event.preventDefault();
		await fetch('/api/v1/auth/login', { method: 'POST' });
		sessionStorage.setItem('auth', 'yes');
		showDashboard();
	};
}
function showDashboard() {
	history.replaceState(null, '', '/dashboard');
	root.innerHTML = '<main id="main-content">' + 'Some content. '.repeat(12) + '</main>';
}
async function start() {
	const isKnown = sessionStorage.getItem('auth') === 'yes';
	const isSignedIn = isKnown && (await fetch('/api/v1/auth/me')).ok;
	setTimeout(isSignedIn ? showDashboard : showForm, 1500);
}
start();
</script>`;

export async function checkRestart(
	session: CrawlSession,
	opts: CrawlerOpts,
	state: CrawlerState,
	assert: (condition: boolean, message: string) => void,
): Promise<void> {
	let signIns = 0;
	let isSessionValid = true;
	const site = Bun.serve({
		fetch: (request) => {
			const { pathname } = new URL(request.url);
			if (pathname === '/api/v1/auth/login') {
				signIns++;
				isSessionValid = true;
				return new Response('{}', {
					headers: { 'set-cookie': 'session=1; HttpOnly; Path=/' },
				});
			}
			if (pathname === '/api/v1/auth/me') {
				const hasCookie = request.headers.get('cookie')?.includes('session=1') ?? false;
				return new Response('{}', { status: hasCookie && isSessionValid ? 200 : 401 });
			}
			return new Response(APP, { headers: { 'content-type': 'text/html' } });
		},
		port: 0,
	});
	const own = { ...opts, baseUrl: `http://127.0.0.1:${String(site.port)}` };
	session.loginCredentials = { email: 'someone', password: 'a-password' };
	const restart = async (): Promise<boolean> => {
		const isBack = await recycleBrowser(session, own, () => {}, state);
		return isBack && Boolean(await session.page?.$('#main-content'));
	};
	try {
		assert(await restart(), 'without a session, the crawl signs in');
		assert(signIns === 1, `and does so once: ${String(signIns)}`);
		assert(await restart(), 'with a session, it comes back');
		assert(signIns === 1, `without another sign-in: ${String(signIns)}`);
		isSessionValid = false;
		assert(await restart(), 'with a session that has ended, it comes back, too');
		assert(signIns === 2, `after one more sign-in: ${String(signIns)}`);
	} finally {
		session.loginCredentials = null;
		await site.stop(true);
	}
}
