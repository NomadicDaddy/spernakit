/** Save a finished crawl's report with its final verdict. */
import path from 'node:path';

import type { CrawlReport } from '../crawltest-types.ts';

import { finishReleaseCapture, type ReleaseBuild, type ReleaseCapture } from './release-capture.ts';

interface FinishedCrawl {
	baseUrl: string;
	buildBefore: null | ReleaseBuild;
	/** The screenshot run, or null when the crawl took no screenshots. */
	capture: null | ReleaseCapture;
	images: { file: string; route: string }[];
	report: CrawlReport;
	/** Where the crawl's own report goes, beside the copy in the capture. */
	reportPath: string;
	root: string;
}

/** Run the analyzer over the capture's preliminary report, then judge the capture as a whole. */
async function finishCapture(crawl: FinishedCrawl, capture: ReleaseCapture): Promise<boolean> {
	const captureReport = path.join(capture.directory, 'report.json');
	await Bun.write(captureReport, `${JSON.stringify(crawl.report, null, '\t')}\n`);
	const analyzer = Bun.spawnSync(
		[process.execPath, 'scripts/crawltest-analyze.ts', '--report', path.resolve(captureReport)],
		{ cwd: crawl.root, stderr: 'inherit', stdout: 'inherit', windowsHide: true },
	);
	return await finishReleaseCapture(
		crawl.root,
		crawl.baseUrl,
		capture,
		crawl.report,
		analyzer.exitCode === 0 ? [] : ['Crawl analyzer failed.'],
		crawl.images,
		crawl.buildBefore,
	);
}

/**
 * Finish the capture, if there is one, and only then write the crawl's report: the analyzer trusts
 * the verdict in the file, so it must not say success before the screenshots have been checked.
 */
export async function publishCrawlReport(crawl: FinishedCrawl): Promise<void> {
	const { capture, report, reportPath } = crawl;
	try {
		if (capture) report.summary.success = await finishCapture(crawl, capture);
	} catch (err) {
		report.summary.success = false;
		throw err;
	} finally {
		await Bun.write(reportPath, JSON.stringify(report, null, 2));
	}
}
