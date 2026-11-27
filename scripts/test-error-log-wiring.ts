#!/usr/bin/env bun
/**
 * Regression coverage for application errors reaching logs/<name>.error.log.
 *
 * The defect this gate was written for: pino sent every level to stdout, and the file named
 * error.log is nothing but the spawned server's stderr stream, opened by
 * scripts/lib/process/spawn-background.ts for `bun run start` and written from the child's stderr
 * by scripts/dev-with-logs.ts for `bun run dev`. So the error log held crashes and interpreter
 * warnings and never a single application error, and every tool that read it to decide whether a
 * start-up was clean was reading a file that could not hold the evidence.
 *
 * The gate runs a probe process through the same wiring and asserts, per configuration mode:
 *
 *  1. An application error entry appears in the error log.
 *  2. It carries the same redaction as the main log: the secret-shaped field is censored and the
 *     plaintext appears nowhere in the file.
 *  3. The main log still holds every level, so errors are copied rather than moved.
 *  4. Process-level stderr still lands in the error log.
 *  5. The same holds whether the process was spawned the way start.ts spawns one (stderr straight
 *     to the file descriptor) or the way dev-with-logs.ts does (stderr piped and written on).
 *  6. A secret under a secret-named key deeper than pino's paths reach (depth 3, inside an array
 *     element, or an Error's own property) is censored in every destination while its neighbouring
 *     labels still arrive, a logged Date and URL arrive as their ISO and href strings, and a URL's
 *     credentials do not.
 *
 * The probe is spawned through the real spawnBackground for the descriptor cases, so a change to
 * that wiring fails here rather than passing on a re-implementation of it.
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { kill } from 'node:process';

import { spawnBackground } from './lib/process/spawn-background.ts';

interface Case {
	/** Configuration mode the probe builds its logger for. */
	mode: 'dev' | 'prod-file' | 'prod';
	/** How the child's streams reach the files: as descriptors, or piped and written on. */
	via: 'fd' | 'pipe';
}

const CASES: Case[] = [
	{ mode: 'dev', via: 'fd' },
	{ mode: 'dev', via: 'pipe' },
	{ mode: 'prod', via: 'fd' },
	{ mode: 'prod-file', via: 'fd' },
];

const PROBE = 'scripts/lib/process/error-log-probe.ts';
const ROOT = join(import.meta.dir, '..');
const WAIT_MS = 20_000;
const POLL_MS = 100;
/** The escape byte, built rather than typed so this file stays plain ASCII. */
const ESC = String.fromCharCode(27);

const failures: string[] = [];
let checks = 0;

function assert(condition: boolean, message: string): void {
	if (condition) {
		checks++;
		return;
	}
	failures.push(message);
}

function read(path: string): string {
	return existsSync(path) ? readFileSync(path, 'utf8') : '';
}

/** dev-with-logs.ts strips ANSI before writing a captured stream to its file; so does this. */
function stripAnsi(text: string): string {
	return text.replaceAll(new RegExp(`${ESC}\\[[0-9;]*m`, 'g'), '');
}

function assertSecretScrubbing(text: string, label: string, marker: string): void {
	const configuredSecret = `${marker}-configured\nsecret/%`;
	const encodedSecret = encodeURIComponent(configuredSecret);
	const expectedLabels = [
		`${marker}-array`,
		`${marker}-bearer`,
		`${marker}-error-cause`,
		`${marker}-error-message`,
		`${marker}-error-stack`,
		`${marker}-escaped`,
		`${marker}-format`,
		`${marker}-generic`,
		`${marker}-short`,
		`${marker}-split`,
		`${marker}-assignment`,
		`${marker}-uri`,
	];
	const forbiddenValues = [
		configuredSecret,
		JSON.stringify(configuredSecret).slice(1, -1),
		encodedSecret,
		encodedSecret.replace(/%[0-9A-F]{2}/g, (match) => match.toLowerCase()),
		`${marker}.bearer-token.signature`,
		`${marker}-assignment-secret`,
		`${marker}-split-file-value`,
		'q7!',
	];

	assert(
		expectedLabels.every((expected) => text.includes(expected)),
		`${label}: every recursive string, array, Error, encoded, Bearer, and assignment fixture must reach the destination`,
	);
	assert(
		forbiddenValues.every((secret) => !text.includes(secret)),
		`${label}: configured, encoded, Bearer, or assignment secret material reached the destination`,
	);
	assertDeepValues(text, label, marker);
}

/**
 * Secret-named keys below pino's fixed paths, and values the scrub hook must not rebuild.
 * @param text The destination's contents.
 * @param label The destination's name, for failure messages.
 * @param marker The run's marker.
 */
function assertDeepValues(text: string, label: string, marker: string): void {
	assert(
		!text.includes(`${marker}-DEEP-SECRET`) && !text.includes(`${marker}-ARRAY-SECRET`),
		`${label}: a secret under a password or token key at depth 3 or in an array element reached the destination`,
	);
	assert(
		text.includes(`${marker}-deep`) && text.includes(`${marker}-in-array`),
		`${label}: the labels beside the deep and in-array secrets must still reach the destination`,
	);
	assert(
		!text.includes(`${marker}-ERROR-SECRET`) && !text.includes(`${marker}-ERROR-TOKEN`),
		`${label}: an Error's own clientSecret or apiToken property at depth 3 reached the destination`,
	);
	assert(
		text.includes(`${marker}-error-label`),
		`${label}: the nested Error's own label must still reach the destination`,
	);
	assert(
		text.includes('2026-11-27T00:00:00.000Z') &&
			text.includes('https://example.test/probe-path?view=1'),
		`${label}: a logged Date and URL must arrive as their ISO and href strings, not rebuilt as {}`,
	);
	assert(
		text.includes('https://example.test/hook') &&
			!text.includes(`${marker}-URL-PASS`) &&
			!text.includes(`${marker}-url-user`),
		`${label}: a logged URL must arrive as its href without its username and password`,
	);
}

/** Whether a spawned probe is still alive. Signal 0 asks without sending anything. */
function isRunning(pid: number): boolean {
	try {
		kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

async function waitFor(check: () => boolean): Promise<boolean> {
	const deadline = Date.now() + WAIT_MS;
	while (Date.now() < deadline) {
		if (check()) return true;
		await Bun.sleep(POLL_MS);
	}
	return check();
}

/** Spawn the probe the way start.ts spawns a server: the log files are the child's descriptors. */
async function runViaDescriptors(logsDir: string, name: string, args: string[]): Promise<void> {
	const pid = spawnBackground(logsDir, name, 'bun', [PROBE, ...args], ROOT);
	if (pid === null) throw new Error(`spawnBackground refused to start the ${name} probe`);

	const errorLog = join(logsDir, `${name}.error.log`);
	const marker = args[1] ?? '';

	// Wait for the logged entry, not for the raw line. The raw line is a direct write to the
	// process's own stderr; the entry travels through a transport worker that has to load its
	// target modules before it can write anything at all, and on a cold module cache that start
	// costs seconds. Waiting on the raw line and then settling for a fixed moment read the files
	// while the worker was still loading, which failed the run that had just reinstalled packages
	// and passed every run after it.
	await waitFor(() => {
		const text = read(errorLog);
		return text.includes(`${marker} error entry`) && text.includes(`${marker} raw stderr line`);
	});
	// The probe exits once its transport has drained, so waiting for it to go also covers the
	// targets this function does not read, such as the rotated file.
	await waitFor(() => !isRunning(pid));
}

/** Spawn the probe the way dev-with-logs.ts does: streams piped, stripped, and written on. */
async function runViaPipes(logsDir: string, name: string, args: string[]): Promise<void> {
	const child = Bun.spawn(['bun', PROBE, ...args], {
		cwd: ROOT,
		stderr: 'pipe',
		stdout: 'pipe',
	});

	const [out, err] = await Promise.all([
		new Response(child.stdout).text(),
		new Response(child.stderr).text(),
	]);
	await child.exited;

	await Bun.write(join(logsDir, `${name}.log`), stripAnsi(out));
	await Bun.write(join(logsDir, `${name}.error.log`), stripAnsi(err));
}

function assertCase(testCase: Case, logsDir: string, name: string, marker: string): void {
	const label = `${testCase.mode} via ${testCase.via}`;
	const mainLog = read(join(logsDir, `${name}.log`));
	const errorLog = read(join(logsDir, `${name}.error.log`));

	assert(
		errorLog.includes(`${marker} error entry`),
		`${label}: an application error must appear in the error log; it held ${JSON.stringify(errorLog.slice(0, 400))}`,
	);
	assert(
		errorLog.includes('Redacted') && !errorLog.includes(`${marker}-PLAINTEXT`),
		`${label}: the error log must carry the same redaction as the main log, censoring the secret-shaped field`,
	);
	assert(
		mainLog.includes(`${marker} bootstrap entry`) &&
			mainLog.includes(`${marker} error entry`) &&
			mainLog.includes(`${marker} info entry`),
		`${label}: the main log must still hold every level, so errors are copied rather than moved`,
	);
	assert(
		!errorLog.includes(`${marker} info entry`),
		`${label}: only error and above belong in the error log; the info entry reached it`,
	);
	assert(
		errorLog.includes(`${marker} raw stderr line`),
		`${label}: process-level stderr must still land in the error log`,
	);
	assert(
		!errorLog.includes(ESC),
		`${label}: the error log is read back out of a file, so it must not carry terminal escapes`,
	);
	assertSecretScrubbing(mainLog, `${label} main log`, marker);
	assertSecretScrubbing(errorLog, `${label} error log`, marker);
}

function assertRolledFile(rollPath: string, marker: string): void {
	const dir = join(rollPath, '..');
	const base = 'probe-roll';
	const rolled = existsSync(dir) ? readdirSync(dir).filter((f) => f.startsWith(base)) : [];
	assert(
		rolled.length > 0,
		`prod-file: file logging must still produce a rotated file; ${dir} held ${JSON.stringify(readdirSync(dir))}`,
	);
	const contents = rolled.map((f) => read(join(dir, f))).join('');
	assert(
		contents.includes(`${marker} error entry`) && contents.includes(`${marker} info entry`),
		'prod-file: the rotated file must still receive every level, unchanged by the error target',
	);
	assertSecretScrubbing(contents, 'prod-file rotated log', marker);
}

const workRoot = mkdtempSync(join(tmpdir(), 'spernakit-error-log-'));

try {
	for (const testCase of CASES) {
		const name = `probe-${testCase.mode}-${testCase.via}`;
		const marker = name.toUpperCase();
		const logsDir = join(workRoot, name);
		mkdirSync(logsDir, { recursive: true });

		const rollPath = join(logsDir, 'probe-roll.log');
		const args = [testCase.mode, marker, rollPath];

		if (testCase.via === 'fd') await runViaDescriptors(logsDir, name, args);
		else await runViaPipes(logsDir, name, args);

		assertCase(testCase, logsDir, name, marker);
		if (testCase.mode === 'prod-file') assertRolledFile(rollPath, marker);
	}
} finally {
	rmSync(workRoot, { force: true, recursive: true });
}

if (failures.length === 0) {
	console.log(
		`[OK] Error-log wiring checks passed (${String(checks)} assertions across ${String(CASES.length)} modes).`,
	);
} else {
	console.error('[FAIL] Error-log wiring regression:');
	for (const failure of failures) console.error(' -', failure);
	process.exit(1);
}
