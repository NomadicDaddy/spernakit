/**
 * How a crawl goes on after it has replaced its browser. The small site signs in as the app does: the
 * tab remembers that somebody is signed in, the server decides, and the page leads to the sign-in
 * form itself, a while after it has loaded.
 */
import type { CrawlSession } from '../crawltest-session.ts';
import type { CrawlerOpts, CrawlerState } from '../crawltest-types.ts';

import { recycleBrowser } from '../crawltest-session.ts';

/**
 * Another site, which the app shows in a frame. It reports what it finds in its own storage, and what
 * somebody types into its form, which looks like the app's.
 */
const OTHER = `<!doctype html><title>x</title><input id="username"><input id="password">
<button type="submit">Sign in</button><script>
fetch('/found?entries=' + sessionStorage.length);
document.oninput = () => fetch('/typed');
</script>`;

const appPage = (frameUrl: string): string => `<!doctype html><title>x</title><div id="root"></div>
<iframe src="${frameUrl}"></iframe><script>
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
	let leadsAway = false;
	let typedElsewhere = 0;
	const foundInFrame: string[] = [];
	const other = Bun.serve({
		fetch: (request) => {
			const { pathname, searchParams } = new URL(request.url);
			if (pathname === '/found') foundInFrame.push(searchParams.get('entries') ?? '');
			if (pathname === '/typed') typedElsewhere++;
			return new Response(OTHER, { headers: { 'content-type': 'text/html' } });
		},
		port: 0,
	});
	const otherUrl = `http://127.0.0.1:${String(other.port)}/`;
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
			if (leadsAway) return Response.redirect(`${otherUrl}login`, 302);
			return new Response(appPage(otherUrl), { headers: { 'content-type': 'text/html' } });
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
		assert(
			foundInFrame.length > 1 && foundInFrame.every((entries) => entries === '0'),
			`a frame of another site gets nothing of the tab: ${foundInFrame.join()}`,
		);
		await session.page?.goto(otherUrl);
		await session.page?.evaluate(() => sessionStorage.setItem('auth', 'yes'));
		assert(await restart(), 'from a page of another site, it comes back');
		assert(signIns === 2, `and takes nothing from there: ${String(signIns)}`);
		isSessionValid = false;
		assert(await restart(), 'with a session that has ended, it comes back, too');
		assert(signIns === 3, `after one more sign-in: ${String(signIns)}`);
		leadsAway = true;
		assert(!(await restart()), 'a dashboard that leads to another site is a failed restart');
		assert(typedElsewhere === 0, 'and nobody types a password there');
	} finally {
		session.reLoginFailed = false;
		session.loginCredentials = null;
		await site.stop(true);
		await other.stop(true);
	}
}
