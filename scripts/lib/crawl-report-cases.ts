/** What a crawl may claim: a saved verdict that holds, and a build that was really recognised. */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import type { CrawlReport } from '../crawltest-types.ts';
import type { ReleaseCapture } from './release-capture.ts';

import { detectServedBuild } from '../crawltest-config.ts';
import { TestResults } from '../crawltest-results.ts';
import { publishCrawlReport } from './crawl-report.ts';
import { sha256 } from './release-build.ts';

type Expect = (condition: boolean, message: string) => void;

const ROOT = resolve(import.meta.dir, '../..');
const BASE = 'http://crawl.test';
const ENTRY = '<div id="root"></div><script type="module" crossorigin src="/assets/index-a1.js">';
const DEV = '<script type="module" src="/@vite/client"></script><div id="root"></div>';

/** What the detector says about one answer: the build, or the reason it refuses. */
async function classify(body: string, init: ResponseInit): Promise<string> {
	const server = Bun.serve({ fetch: () => new Response(body, init), port: 0 });
	try {
		return await detectServedBuild(`http://127.0.0.1:${String(server.port)}`);
	} catch (err) {
		return err instanceof Error ? err.message : String(err);
	} finally {
		await server.stop(true);
	}
}

async function checkServedBuild(expect: Expect): Promise<void> {
	const html = { headers: { 'content-type': 'text/html; charset=utf-8' } };
	const cases: [string, string, ResponseInit][] = [
		['dev', DEV, html],
		['production', ENTRY, html],
		['HTTP 503', '<h1>Bad gateway</h1>', { ...html, status: 503 }],
		['application/json', '{"ok":true}', { headers: { 'content-type': 'application/json' } }],
		["isn't this app's", '<h1>Welcome to nginx!</h1>', html],
	];
	for (const [expected, body, init] of cases) {
		const got = await classify(body, init);
		expect(got.includes(expected), `6: the build check must say "${expected}", got "${got}"`);
	}
}

function captureIn(directory: string): ReleaseCapture {
	const viewport = { height: 1, width: 1 };
	mkdirSync(directory, { recursive: true });
	return {
		contract: { routes: [], schema: 1, viewport },
		directory,
		release: false,
		run: 'fixture',
		scope: { check404: false, page: '/dashboard', startFrom: null, viewport },
		source: { clean: true, commit: 'fixture', tree: 'fixture' },
		version: '0.0.0',
	};
}

function analyzerExit(report: string): number {
	const { exitCode } = Bun.spawnSync(
		[process.execPath, 'scripts/crawltest-analyze.ts', '--report', resolve(report)],
		{ cwd: ROOT, stderr: 'ignore', stdout: 'ignore', windowsHide: true },
	);
	return exitCode ?? 1;
}

/** One visited page, captured with or without its picture; the two saved reports and the manifest. */
async function publish(dir: string, withImage: boolean) {
	const capture = captureIn(join(dir, 'capture'));
	const reportPath = join(dir, 'crawltest.json');
	const results = new TestResults();
	results.visitedUrls.add(`${BASE}/dashboard`);
	const report: CrawlReport = results.generateReport();
	report.summary.success = true;
	report.summary.screenshotsTaken = withImage ? 1 : 0;
	if (withImage) writeFileSync(join(capture.directory, 'dashboard.png'), 'picture');
	await publishCrawlReport({
		baseUrl: BASE,
		buildBefore: null,
		capture,
		images: withImage ? [{ file: 'dashboard.png', route: '/dashboard' }] : [],
		report,
		reportPath,
		root: ROOT,
	});
	const captureReport = join(capture.directory, 'report.json');
	const manifest = JSON.parse(
		readFileSync(join(capture.directory, 'crawl-result.json'), 'utf8'),
	) as { reportSha256: string; status: string };
	return {
		exits: [analyzerExit(reportPath), analyzerExit(captureReport)].join(),
		hashMatches: manifest.reportSha256 === sha256(readFileSync(captureReport, 'utf8')),
		status: manifest.status,
		verdicts: [reportPath, captureReport]
			.map((file) => JSON.parse(readFileSync(file, 'utf8')) as CrawlReport)
			.map((saved) => String(saved.summary.success))
			.join(),
	};
}

/** The analysis finds a page's LCP although the app reports it under placeholders. */
function lcpCoverage(dir: string): string {
	const results = new TestResults();
	const pages = {
		'/dashboards/shared/an-invalid-token-of-some-length': '/dashboards/shared/:token',
		'/files/a1b2c3d4-aaaa-bbbb-cccc-0123456789ab': '/files/:uuid',
		'/silent': null,
		'/workspaces/12/settings': '/workspaces/:id/settings',
	};
	const timestamp = new Date().toISOString();
	for (const [path, reported] of Object.entries(pages)) {
		results.addContentAssertion({
			hasContent: true,
			hasHeading: true,
			is404Page: false,
			isErrorPage: false,
			textLength: 100,
			timestamp,
			url: `${BASE}${path}`,
			viewport: { height: 1, width: 1 },
		});
		if (reported === null) continue;
		results.addWebVital({
			name: 'LCP',
			navigationType: 'navigate',
			rating: 'good',
			timestamp,
			url: `${BASE}${reported}`,
			value: 9,
		});
	}
	const report = join(dir, 'lcp.json');
	writeFileSync(report, JSON.stringify(results.generateReport()));
	const { stdout } = Bun.spawnSync(
		[process.execPath, 'scripts/crawltest-analyze.ts', '--report', report],
		{ cwd: ROOT, stderr: 'ignore', windowsHide: true },
	);
	return /LCP measured.*/.exec(stdout.toString())?.[0] ?? stdout.toString();
}

export async function checkCrawlReports(expect: Expect): Promise<void> {
	await checkServedBuild(expect);
	const dir = mkdtempSync(join(tmpdir(), 'crawl-report-'));
	try {
		const coverage = lcpCoverage(dir);
		expect(coverage.includes('3 of 4'), `6: the pages with an LCP are counted: ${coverage}`);
		const failed = await publish(join(dir, 'failed'), false);
		expect(failed.status === 'failed', '6: a page with no screenshot must fail the capture');
		expect(
			failed.verdicts === 'false,false' && failed.exits === '1,1',
			`6: both saved reports must record it, got ${JSON.stringify(failed)}`,
		);
		const complete = await publish(join(dir, 'complete'), true);
		expect(
			complete.status === 'diagnostic' &&
				complete.verdicts === 'true,true' &&
				complete.exits === '0,0',
			`6: a complete capture stays readable, got ${JSON.stringify(complete)}`,
		);
		expect(
			failed.hashMatches && complete.hashMatches,
			'6: the manifest hash is of the saved report',
		);
	} finally {
		rmSync(dir, { force: true, recursive: true });
	}
}
