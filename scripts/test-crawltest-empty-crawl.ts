#!/usr/bin/env bun
/**
 * Regression test for audit-testing-1795852267-crawltest-reports-success-after-testing-zero-routes:
 * a crawl that visits no route fails, and only a real route content assertion lets one pass.
 *
 * The real WebCrawler (scripts/crawltest-crawler.ts) and the real reporter (printReport in
 * scripts/crawltest-reporting.ts, which sets the CLI exit status) run in a child process per case,
 * with in-memory fixtures in place of the browser: mock.module stands in for route discovery (the
 * routes a crawl would find), the per-route visit (which records a content assertion when the
 * fixture's page has content), and the session and test-data helpers that would drive Chrome. The
 * parent reads the child's report and exit code.
 * 1. Empty discovery: a CRAWL_NO_ROUTES error, success false, "Test failed", exit 1. With
 *    --start-from given as well, the error still names the prefix (startFrom in its details).
 * 2. A --start-from prefix that matches nothing: CRAWL_NO_ROUTES naming the prefix and the
 *    discovered count, no visit, success false, exit 1.
 * 3. A matched route whose content assertion completes: success true, "All tests passed!", exit 0.
 * 4. A visited route that records no content assertion: success false and exit 1 with no error,
 *    and the reporter says no route content assertion ran.
 * 5. The rule itself (TestResults): screenshots and a passing special 404 check, which record no
 *    content assertion, do not make a crawl pass; one ordinary content assertion does.
 * 6. What the saved reports and the build stamp may claim (lib/crawl-report-cases.ts).
 */
import { mock } from 'bun:test';
import { argv, execPath, exit } from 'node:process';

import type { ContentAssertionEntry } from './crawltest-types.ts';

import { TestResults } from './crawltest-results.ts';
import { checkCrawlReports } from './lib/crawl-report-cases.ts';

const BASE = 'http://crawl.test';
interface Fixture {
	assertContent: boolean;
	discovered: string[];
	startFrom: null | string;
}
const FIXTURES: Record<string, Fixture> = {
	'assertion-free': { assertContent: false, discovered: [`${BASE}/dashboard`], startFrom: null },
	empty: { assertContent: true, discovered: [], startFrom: null },
	'empty-prefixed': { assertContent: true, discovered: [], startFrom: '/settings' },
	matched: {
		assertContent: true,
		discovered: [`${BASE}/dashboard`, `${BASE}/settings/users`],
		startFrom: '/settings',
	},
	unmatched: { assertContent: true, discovered: [`${BASE}/dashboard`], startFrom: '/settings' },
};

function assertion(url: string, hasContent: boolean): ContentAssertionEntry {
	return {
		hasContent,
		hasHeading: true,
		is404Page: false,
		isErrorPage: false,
		textLength: hasContent ? 200 : 0,
		timestamp: new Date().toISOString(),
		url,
		viewport: { height: 1309, width: 2250 },
	};
}

/** Child: run one fixture through the real crawler and reporter; printReport exits. */
async function runChild(name: string): Promise<void> {
	const fixture = FIXTURES[name];
	if (!fixture) throw new Error(`unknown case ${name}`);
	const visited: string[] = [];
	const noop = async (): Promise<void> => {};
	mock.module('./crawltest-discovery', () => ({
		discoverRoutes: async () => fixture.discovered,
	}));
	mock.module('./crawltest-visit', () => ({
		visitRoute: async (
			_s: unknown,
			results: TestResults,
			_o: unknown,
			_st: unknown,
			_r: string,
			route: string,
		) => {
			visited.push(route);
			results.visitedUrls.add(route);
			if (fixture.assertContent) results.addContentAssertion(assertion(route, true));
		},
	}));
	mock.module('./crawltest-public', () => ({ visitPublicPages: noop }));
	mock.module('./crawltest-session', () => ({
		flushRateLimits: () => {},
		launchSession: noop,
		loginSession: noop,
		recycleBrowser: noop,
	}));
	mock.module('./crawltest-pages', () => ({
		cleanupTestData: noop,
		ensureTestDashboard: noop,
		test404Page: noop,
		testBugReport: noop,
		workspaceSettingsRoutes: async () => [],
	}));
	const { WebCrawler } = await import('./crawltest-crawler.ts');
	const { printReport } = await import('./crawltest-reporting.ts');
	const crawler = new WebCrawler(BASE, { startFrom: fixture.startFrom });
	// The in-memory page: the crawler only checks that one exists; every use of it is a stub above.
	(crawler as unknown as { session: { page: object } }).session.page = {};
	await crawler.crawl();
	const report = crawler.getResults().generateReport();
	console.log(
		`REPORT ${JSON.stringify({ errors: report.errors, summary: report.summary, visited })}`,
	);
	printReport(report, 'in-memory');
}

interface ChildResult {
	code: number;
	errors: { details: Record<string, unknown>; message: string; type: string }[];
	output: string;
	success: boolean;
	visited: string[];
}
function child(name: string): ChildResult {
	const run = Bun.spawnSync([execPath, import.meta.path, '--case', name], {
		stderr: 'pipe',
		stdout: 'pipe',
	});
	const output = `${run.stdout.toString()}${run.stderr.toString()}`;
	const line = output.split('\n').find((l) => l.startsWith('REPORT ')) ?? 'REPORT {}';
	const parsed = JSON.parse(line.slice(7)) as {
		errors?: ChildResult['errors'];
		summary?: { success: boolean };
		visited?: string[];
	};
	return {
		code: run.exitCode ?? 1,
		errors: parsed.errors ?? [],
		output,
		success: parsed.summary?.success ?? true,
		visited: parsed.visited ?? [],
	};
}

const caseArg = argv.indexOf('--case');
if (caseArg !== -1) {
	await runChild(argv[caseArg + 1] ?? '');
} else {
	const failures: string[] = [];
	let checks = 0;
	const expect = (condition: boolean, message: string): void => {
		checks += 1;
		if (!condition) failures.push(message);
	};

	const empty = child('empty');
	expect(
		empty.code === 1 && !empty.success && empty.output.includes('Test failed'),
		`1: empty discovery must fail with exit 1, got ${String(empty.code)}`,
	);
	expect(
		empty.errors.some((e) => e.type === 'CRAWL_NO_ROUTES' && e.details.discovered === 0),
		`1: empty discovery records CRAWL_NO_ROUTES, got ${JSON.stringify(empty.errors)}`,
	);

	// Roger #71723: empty discovery with --start-from keeps the requested prefix.
	const emptyPrefixed = child('empty-prefixed');
	expect(
		emptyPrefixed.code === 1 &&
			emptyPrefixed.errors.some(
				(e) =>
					e.type === 'CRAWL_NO_ROUTES' &&
					e.details.discovered === 0 &&
					e.details.startFrom === '/settings' &&
					e.message.includes('"/settings"'),
			),
		`1b: empty discovery with --start-from names the prefix, got ${JSON.stringify(emptyPrefixed.errors)}`,
	);

	const unmatched = child('unmatched');
	expect(
		unmatched.code === 1 && !unmatched.success,
		`2: an unmatched prefix must fail, got ${String(unmatched.code)}`,
	);
	expect(
		unmatched.errors.some(
			(e) =>
				e.type === 'CRAWL_NO_ROUTES' &&
				e.details.startFrom === '/settings' &&
				e.details.discovered === 1 &&
				e.message.includes('"/settings"'),
		) && unmatched.visited.length === 0,
		`2: CRAWL_NO_ROUTES names the prefix and count, nothing visited, got ${JSON.stringify(unmatched.errors)}`,
	);

	const matched = child('matched');
	expect(
		matched.code === 0 && matched.success && matched.output.includes('All tests passed!'),
		`3: a matched route with content passes with exit 0, got ${String(matched.code)}`,
	);
	expect(
		JSON.stringify(matched.visited) === JSON.stringify([`${BASE}/settings/users`]),
		`3: only the matched route is visited, got ${JSON.stringify(matched.visited)}`,
	);

	const silent = child('assertion-free');
	expect(
		silent.code === 1 && !silent.success && silent.errors.length === 0,
		`4: a visit with no content assertion fails without an error, got ${String(silent.code)}`,
	);
	expect(
		silent.output.includes('No route content assertion ran'),
		'4: the reporter says no route content assertion ran',
	);

	const special = new TestResults();
	special.screenshotsTaken = 3;
	expect(
		!special.generateReport().summary.success,
		'5: screenshots and a 404 check alone do not pass',
	);
	special.addContentAssertion(assertion(`${BASE}/dashboard`, true));
	expect(special.generateReport().summary.success, '5: one ordinary content assertion passes');

	await checkCrawlReports(expect);

	if (failures.length > 0) {
		console.error(
			`crawltest empty crawl: ${String(failures.length)} failure(s) of ${String(checks)} checks`,
		);
		for (const failure of failures) console.error(`  - ${failure}`);
		exit(1);
	}
	console.log(`crawltest empty crawl: all ${String(checks)} checks passed`);
}
