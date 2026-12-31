/** What crawltest-rules.ts accepts, address by address. */
import { appLinks, isExpectedLanding, isSignInRequest } from '../crawltest-rules.ts';

const BASE = 'http://app.test:3330';

export function checkRules(assert: (condition: boolean, message: string) => void): void {
	const landing = (from: string, to: string): boolean =>
		isExpectedLanding(`${BASE}${from}`, `${BASE}${to}`);
	for (const [from, to] of [
		['/settings', '/settings/application'],
		['/workspaces/1/settings', '/workspaces/1/settings/general'],
		['/admin', '/settings/application'],
		['/', '/dashboard'],
		['/settings/database?panel=erd', '/settings/database?table=users'],
		['/profile/', '/profile'],
	] as const) {
		assert(landing(from, to), `${from} may end at ${to}`);
	}
	for (const [from, to] of [
		['/settings/users', '/dashboard'],
		['/settings/users', '/login'],
		['/settings/users', '/settings/application'],
		['/settings', '/settings-old'],
		['/', '/login'],
		['/admin', '/dashboard'],
	] as const) {
		assert(!landing(from, to), `${from} must not end at ${to}`);
	}
	assert(
		!isExpectedLanding('http://app.test/a', 'http://app.test.example/a'),
		'the same path on another host is another page',
	);

	for (const name of ['login', 'me', 'refresh']) {
		assert(isSignInRequest(`${BASE}/api/v1/auth/${name}`), `auth/${name} may answer 401`);
	}
	assert(!isSignInRequest(`${BASE}/api/v1/users?next=/api/v1/auth/me`), 'no other request may');

	const links = appLinks(
		[
			'http://app.test:3330/dashboard',
			'http://app.test:3330/login',
			'http://app.test:33301/dashboard',
			'http://app.test:3330.example/dashboard',
			'http://other.test/dashboard',
			'mailto:someone@example.com',
		].filter((url) => URL.canParse(url)),
		'http://app.test:3330/',
	);
	assert(links.join() === 'http://app.test:3330/dashboard', `only the app's own page: ${links}`);
	const sameStart = appLinks(
		['http://app.test.example/a', 'http://app.test/a'],
		'http://app.test',
	);
	assert(sameStart.join() === 'http://app.test/a', 'a host that begins alike is another host');
}
