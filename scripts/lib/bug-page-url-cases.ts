/**
 * The page-URL half of the bug intake gate (`scripts/test-bug-report-whitespace.ts`): no credential
 * in a page address is sent, stored or answered.
 */
import type { createApiApp } from '../../backend/src/create-api-app.ts';

import { getConfig } from '../../backend/src/config/configLoader.ts';
import { getDb } from '../../backend/src/db/index.ts';
import { bugReports } from '../../backend/src/db/schema/bugReports.ts';
import { signAccessToken } from '../../backend/src/plugins/auth.ts';
import { getById } from '../../backend/src/services/bugReportService.ts';
import { captureBugMetadata } from '../../frontend/src/lib/bugReport.ts';
import { seedUserId } from './temp-db-app.ts';

type App = ReturnType<typeof createApiApp>;

const BUGS = '/api/v1/bugs';

/** Run the browser's own capture as if the page stood at `href`. */
function captureAt(href: string): Record<string, unknown> {
	const { hash, origin, pathname, search } = new URL(href);
	const browser = {
		document: { documentElement: { classList: { contains: () => false } } },
		localStorage: {},
		window: {
			innerHeight: 844,
			innerWidth: 390,
			location: { hash, href, origin, pathname, search },
			screen: { height: 844, width: 390 },
		},
	};
	const names = Object.keys(browser);
	const before = names.map((name) => Object.getOwnPropertyDescriptor(globalThis, name));
	Object.assign(globalThis, browser);
	try {
		return captureBugMetadata();
	} finally {
		names.forEach((name, index) => {
			const descriptor = before[index];
			if (descriptor) Object.defineProperty(globalThis, name, descriptor);
			else Reflect.deleteProperty(globalThis, name);
		});
	}
}

/** The metadata an administrator is answered with, from the listing and from the single report. */
async function readBack(app: App, id: number): Promise<(Record<string, unknown> | undefined)[]> {
	const token = signAccessToken({ id: seedUserId('ADMIN'), role: 'ADMIN' });
	const headers = { cookie: `${getConfig().security.authCookieName}=${token}` };
	type Row = { id: number; metadata: Record<string, unknown> };
	const listed = await app.handle(new Request(`http://localhost${BUGS}`, { headers }));
	const single = await app.handle(
		new Request(`http://localhost${BUGS}/${String(id)}`, { headers }),
	);
	const rows = ((await listed.json()) as { data: Row[] }).data;
	const row = ((await single.json()) as { data: Row }).data;
	return [rows.find((entry) => entry.id === id)?.metadata, row.metadata];
}

/**
 * No credential in a page URL is sent, stored or answered, and the page can still be told.
 *
 * Three ways in: the browser's capture, a client that sends the full address itself, and a row
 * stored before either of them was cleaned.
 */
async function pageUrlKeepsNoCredential(
	assert: (condition: boolean, message: string) => void,
	app: App,
	submit: (body: unknown) => Promise<Response>,
): Promise<void> {
	const page = 'https://app.example.com/reset-password';
	const full =
		'https://someone:pw-fixture@app.example.com/reset-password?token=q-fixture#f-fixture';
	const captured = captureAt(`${page}?token=q-fixture#f-fixture`);
	assert(captured.url === page, `the browser must send ${page}, got ${String(captured.url)}`);
	assert(captured.pathname === '/reset-password', 'the browser must still send the pathname');

	const cases: { expected: string | undefined; label: string; url: unknown }[] = [
		{ expected: page, label: 'the captured URL', url: captured.url },
		{ expected: page, label: 'a full address', url: full },
		{ expected: undefined, label: 'an unreadable address', url: 'not a url ?token=q-fixture' },
		{ expected: undefined, label: 'a data address', url: 'data:text/plain,q-fixture' },
	];
	for (const item of cases) {
		const metadata = { ...captured, url: item.url };
		const response = await submit({ description: item.label, metadata });
		assert(response.status === 200, `${item.label} must be accepted, got ${response.status}`);
		if (response.status !== 200) continue;
		const { data } = (await response.json()) as { data: { id: number } };
		const row = getById(data.id);
		assert(row?.metadata?.url === item.expected, `${item.label}: stored ${row?.metadata?.url}`);
		assert(row?.metadata?.language === captured.language, `${item.label}: lost other metadata`);
		assert(!JSON.stringify(row).includes('-fixture'), `${item.label}: a credential was stored`);
	}

	const old = getDb()
		.insert(bugReports)
		.values({ description: 'old', metadata: { language: 'en', url: full }, title: 'old' })
		.returning()
		.get();
	for (const metadata of await readBack(app, old.id)) {
		assert(metadata?.url === page, `an old report must answer ${page}, got ${metadata?.url}`);
		assert(metadata?.language === 'en', 'an old report must keep its other metadata');
	}
}

export { pageUrlKeepsNoCredential };
