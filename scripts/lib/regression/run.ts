/**
 * Run a parsed regression suite against isolated instances, one database per case.
 *
 * The seed runs once: a backend starts on `seed.db`, migrates and seeds it, and stops, and the file
 * is checkpointed so it holds no WAL. That is the snapshot. Each case then copies it to its own
 * `tc-00n.db`, starts its own backend, signs in through crawltest's loginSession in the managed
 * browser, and runs its steps. Every case starts from the same seeded state, so no case can change
 * another's baseline, and `restartBackend` restarts only that case's backend on its own file.
 */
import type { Browser, Page } from 'puppeteer';

import type { TestCase } from './suite.ts';

import { getSeedCredential } from '../../../backend/src/utils/auth/passwordGenerator.ts';
import { TestResults } from '../../crawltest-results.ts';
import { type CrawlSession, loginSession } from '../../crawltest-session.ts';
import { type Backend, killLiveBackends, startBackend, stopBackend } from './backend.ts';
import { closeBounded, launchManaged } from './browser.ts';
import { keepOnlyEvidence } from './cleanup.ts';
import { startFrontendProxy } from './frontend-proxy.ts';
import {
	copySnapshot,
	createRun,
	freezeSnapshot,
	removeAbandonedRuns,
	removeRun,
	type Run,
} from './instance.ts';
import { guardOrigin, runStep, type StepContext } from './steps.ts';

export interface CaseResult {
	error?: string;
	id: string;
	title: string;
}

/** A flow to play against its own instance: a case of the suite, or one of the gate's own. */
export interface Scenario {
	id: string;
	play: (ctx: StepContext) => Promise<void>;
	role: string;
	title: string;
}

type SeedRole = Parameters<typeof getSeedCredential>[0];

/** Print each path a cleanup could not remove; reported, never thrown over the run's result. */
function warnUnremoved(failed: string[]): void {
	for (const path of failed) {
		console.error(`[WARN] could not remove generated config or data: ${path}`);
	}
}

function signInAs(role: string): { email: string; password: string } {
	const credential = getSeedCredential(role as SeedRole);
	if (credential === undefined) throw new Error(`no seeded user holds the role "${role}".`);
	return credential;
}

/**
 * Close the case's browser and stop its backend. Both start at once and each is bounded, so
 * neither can hold the other up, and the first failure is thrown once both have settled.
 */
async function release(browser: Browser | null, backend: Backend | null): Promise<void> {
	const outcomes = await Promise.allSettled([
		browser === null ? Promise.resolve() : closeBounded(browser),
		backend === null ? Promise.resolve() : stopBackend(backend),
	]);
	const failed = outcomes.find((outcome) => outcome.status === 'rejected');
	if (failed !== undefined) throw failed.reason;
}

async function runCase(
	run: Run,
	scenario: Scenario,
	index: number,
	frontend: ReturnType<typeof startFrontendProxy>,
): Promise<CaseResult> {
	const dbFile = `tc-${String(index + 1).padStart(3, '0')}.db`;
	copySnapshot(run, 'seed.db', dbFile);
	let backend: Backend | null = null;
	let browser: Browser | null = null;
	try {
		backend = await startBackend(run, frontend.origin, dbFile);
		frontend.setBackend(backend.origin);
		browser = await launchManaged();
		const page: Page = await browser.newPage();
		await page.setViewport({ height: 900, width: 1440 });
		const session: CrawlSession = {
			browser,
			isLoggedIn: false,
			loginCredentials: null,
			page,
			reLoginFailed: false,
		};
		const opts = {
			baseUrl: frontend.origin,
			capturesVitals: false,
			contentMinLength: 0,
			interactionDelay: 0,
			loginCredentials: null,
			pageSettleDelay: 500,
			readOnly: false,
			screenshotDir: null,
			testBug: false,
			timeout: 30_000,
		};
		const credential = signInAs(scenario.role);
		const ctx = {
			origin: frontend.origin,
			page,
			restartBackend: async (): Promise<void> => {
				if (backend !== null) await stopBackend(backend);
				backend = null;
				backend = await startBackend(run, frontend.origin, dbFile);
				frontend.setBackend(backend.origin);
			},
			runId: run.id,
			signIn: async (): Promise<void> => {
				const shot = `${run.dir}/${scenario.id}-login-error.png` as const;
				await loginSession(
					session,
					new TestResults(),
					opts,
					credential.email,
					credential.password,
					shot,
				);
			},
		};
		const { id, title } = scenario;
		try {
			await scenario.play(ctx);
		} catch (err) {
			return { error: err instanceof Error ? err.message : String(err), id, title };
		}
		return { id, title };
	} finally {
		await release(browser, backend);
	}
}

/** A case of the suite file, step by step. The page may not leave its origin in any of them. */
export function suiteScenario({ id, role, steps, title }: TestCase): Scenario {
	const play = async (ctx: StepContext): Promise<void> => {
		const leftOrigin = guardOrigin(ctx.page, ctx.origin);
		for (const [index, step] of steps.entries()) {
			try {
				await runStep(step, ctx);
				leftOrigin();
			} catch (err) {
				const why = err instanceof Error ? err.message : String(err);
				throw new Error(`step ${String(index + 1)}: ${why}`, { cause: err });
			}
		}
	};
	return { id, play, role, title };
}

/** Run every scenario in order and report each one; teardown always runs. */
export async function runSuite(scenarios: Scenario[]): Promise<CaseResult[]> {
	const kept = removeAbandonedRuns();
	if (kept.length > 0)
		console.log(`   Left in place (not provably abandoned): ${kept.join(', ')}`);
	const run = createRun();
	let frontend: null | ReturnType<typeof startFrontendProxy> = null;
	// An interrupted gate must not orphan backends; puppeteer already closes Chrome on these.
	const interrupted = (): void => {
		killLiveBackends();
		process.exit(130);
	};
	process.once('SIGINT', interrupted);
	process.once('SIGTERM', interrupted);
	let keepEvidence = true;
	try {
		frontend = startFrontendProxy();
		const seed = await startBackend(run, frontend.origin, 'seed.db');
		await stopBackend(seed);
		freezeSnapshot(run, 'seed.db');
		const results: CaseResult[] = [];
		for (const [index, scenario] of scenarios.entries()) {
			const result = await runCase(run, scenario, index, frontend);
			console.log(
				result.error === undefined
					? `[PASS] ${result.id}: ${result.title}`
					: `[FAIL] ${result.id}: ${result.title} -- ${result.error}`,
			);
			results.push(result);
		}
		keepEvidence = results.some((result) => result.error !== undefined);
		return results;
	} finally {
		process.off('SIGINT', interrupted);
		process.off('SIGTERM', interrupted);
		frontend?.stop();
		if (keepEvidence) {
			// Only the logs and login-error screenshots explain a failure. The generated config
			// holds private keys and the databases hold seeded accounts, and this tree can be
			// mirrored whatever .gitignore says, so those go either way. A later run removes the
			// rest once it is an hour old and this process is gone.
			// Reported, not thrown: the case failure that brought us here is the error to show.
			const failed = keepOnlyEvidence(run.dir);
			warnUnremoved(failed);
			console.log(
				failed.length === 0
					? `   Evidence (logs and screenshots only) kept in ${run.dir}`
					: `   Evidence kept in ${run.dir}, with the ${String(failed.length)} item(s) above still in it`,
			);
		} else {
			// The same config-first removal: a locked file must not leave the keys behind on a pass.
			warnUnremoved(removeRun(run));
		}
	}
}
