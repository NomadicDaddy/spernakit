#!/usr/bin/env bun
/**
 * Regression test for the logs of `bun run start`.
 *
 * It runs the real supervisor (lib/process/scrubbed-child.ts) in a folder of its own, with a small
 * limit in place of 10 MB: below the limit, past it, started again, and on a later day. Both logs
 * keep their seven newest parts, no line is lost on the way out, no secret reaches a file, and
 * clear-logs.ts removes all of it.
 */
import { Database } from 'bun:sqlite';
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	utimesSync,
	writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exit } from 'node:process';

import { RotatingLog } from './lib/process/dev-log-rotation.ts';
import { scrubbedChildPath } from './lib/process/scrubbed-child.ts';
import { scrubbedEnv } from './lib/regression/scrubbed-env.ts';

const LIMIT_BYTES = 2_048;
const KEPT_FILES = 7;
const SECRET = 'made-up-value-of-a-secret';
const LOGS = ['backend.log', 'backend.error.log'] as const;
type Log = (typeof LOGS)[number];
/** Somebody else's files, whose names come close to ours. */
const FOREIGN = ['backend.log.txt', 'notes-backend.txt', '20261229-1331-1-other.log'];

const root = mkdtempSync(join(tmpdir(), 'spernakit-log-retention-'));
const logsDir = join(root, 'logs');
const failures: string[] = [];
let checks = 0;

function assert(condition: boolean, message: string): void {
	checks++;
	if (!condition) failures.push(message);
}

/** The server: numbered lines on both streams, a secret in two halves, and a last line at once. */
const SERVER = `
const [label, lines] = process.argv.slice(1);
const both = (text) => { process.stdout.write(text); process.stderr.write(text); };
for (let i = 1; i <= Number(lines); i++) {
	both(label + ' line ' + i + ' ' + '.'.repeat(80) + '\\n');
	if (i % 5 === 0) await Bun.sleep(1);
}
const secret = process.env.APP_VERSION;
both(label + ' secret ' + secret.slice(0, 9));
await Bun.sleep(60);
both(secret.slice(9) + '\\n' + label + ' last line');
process.exitCode = 3;
`;

/** Run the supervisor as start.ts does, but with the small limit. */
async function runServer(label: string, lines: number): Promise<void> {
	const args = [root, logsDir, 'backend', root, 'bun', '-e', SERVER, label, String(lines)];
	const call = `const { runScrubbedChild } = await import(${JSON.stringify(scrubbedChildPath)});
runScrubbedChild(${JSON.stringify(args)}, ${String(LIMIT_BYTES)});`;
	const child = Bun.spawn(['bun', '-e', call], {
		cwd: root,
		env: { ...scrubbedEnv(), APP_SLUG: 'app', APP_VERSION: SECRET },
		stderr: 'pipe',
		stdout: 'pipe',
		windowsHide: true,
	});
	const [code, stderr] = await Promise.all([child.exited, new Response(child.stderr).text()]);
	assert(
		code === 3,
		`${label}: the server's exit code must be passed on, got ${code}: ${stderr}`,
	);
}

/** The files moved aside for one log. A plain prefix would mix up the two logs. */
function movedAside(log: Log): string[] {
	const stem = log.replace(/\.log$/, '');
	return readdirSync(logsDir).filter(
		(file) => file !== log && (file.startsWith(`${stem}-2`) || file.endsWith(`-${log}`)),
	);
}

function read(file: string): string {
	return readFileSync(join(logsDir, file), 'utf8');
}

/** Everything one log holds, the parts moved aside included. */
function readAll(log: Log): string {
	return [...movedAside(log), log].map(read).join('');
}

function forEachLog(check: (log: Log) => void): void {
	for (const log of LOGS) check(log);
}

/** Older files, by the names from before and after 3.58, and an empty one that is the newest. */
function addOldFiles(): void {
	for (let day = 10; day < 20; day++) {
		const time = new Date(`2026-11-${String(day)}T12:00:00Z`);
		const names = [
			`backend-2026-11-${String(day)}T12-00-00.log`,
			`202611${String(day)}-1200-1-backend.error.log`,
		];
		for (const name of names) {
			writeFileSync(join(logsDir, name), `old ${String(day)}\n`);
			utimesSync(join(logsDir, name), time, time);
		}
	}
	writeFileSync(join(logsDir, 'backend-2026-11-20T12-00-00.log'), '');
	for (const name of FOREIGN) writeFileSync(join(logsDir, name), 'not ours\n');
}

/**
 * On Windows SQLite keeps other programs from moving or removing a file that it has open. A log held
 * like that goes on in the same file, from the first line of a start on, and is moved once it's free.
 */
async function heldLogCase(): Promise<void> {
	if (process.platform !== 'win32') return;
	const reported: string[] = [];
	const report = {
		error: (message: string): void => void reported.push(message),
		info: (message: string): void => void reported.push(message),
	};
	const dir = join(root, 'held');
	const log = join(dir, 'backend.log');
	mkdirSync(dir);
	writeFileSync(log, 'full before the start\n');
	const old = Array.from({ length: 10 }, (_, day) =>
		join(dir, `backend-2026-11-1${String(day)}T12-00-00.log`),
	);
	for (const [day, file] of old.entries()) {
		writeFileSync(file, 'old\n');
		utimesSync(file, day, day);
	}
	const holders = [log, old[2] ?? ''].map((file) => new Database(file));

	const retryMs = 2_000;
	const writer = new RotatingLog(dir, 'backend.log', report, 10, retryMs);
	const lines = Array.from({ length: 30 }, (_, index) => `line ${String(index)}\n`);
	for (const line of lines.slice(0, 20)) writer.write(line);
	const held = readFileSync(log, 'utf8');
	assert(
		held.startsWith('full before the start\n') && held.includes(lines.slice(0, 20).join('')),
		`a log that is held open must go on in the same file: ${held}`,
	);
	const refusals = held.split('goes on in the same file').length - 1;
	assert(refusals === 1, `the log tells of one try, not one a line: ${String(refusals)}`);
	assert(held.includes('older files stay for now'), 'the log names an old file it must leave');
	const left = old.map((file) => existsSync(file)).join();
	assert(
		left === 'false,false,true,true,true,true,true,true,true,true',
		`one old file that is held must not keep the older ones: ${left}`,
	);

	for (const holder of holders) holder.close();
	await Bun.sleep(retryMs + 100);
	for (const line of lines.slice(20)) writer.write(line);
	writer.end();
	const moved = readdirSync(dir).filter((file) => !old.includes(join(dir, file)));
	const all = moved.map((file) => readFileSync(join(dir, file), 'utf8')).join('');
	assert(moved.length > 1, 'a log that is free again must be moved aside');
	assert(!existsSync(old[2] ?? ''), 'an old file that is free again must go');
	const wrong = lines.filter((line) => all.split(line).length !== 2);
	assert(wrong.length === 0, `no line may be missing or doubled: ${wrong.join('')}`);
	assert(
		reported.some((message) => message.startsWith('Moved backend.log')),
		`the launcher hears of the move: ${reported.join('; ')}`,
	);
}

async function main(): Promise<void> {
	for (const folder of ['config', 'logs', 'scripts'])
		mkdirSync(join(root, folder), { recursive: true });
	writeFileSync(
		join(root, 'config', 'app.json'),
		JSON.stringify({ apiKeys: { apiKey: SECRET } }),
	);
	addOldFiles();
	await heldLogCase();

	await runServer('first', 3);
	forEachLog((log) => {
		const kept = movedAside(log);
		assert(kept.length === KEPT_FILES, `${log}: the pile must shrink to seven: ${kept.join()}`);
		assert(!readAll(log).includes('old 12'), `${log}: the oldest ones must go`);
	});

	await runServer('second', 3);
	forEachLog((log) => {
		const text = read(log);
		assert(
			text.includes('first line 1 ') && text.includes('second last line'),
			`${log}: below the limit, a restart must go on in the same file: ${text}`,
		);
	});

	await runServer('third', 60);
	forEachLog((log) => {
		const text = readAll(log);
		assert(movedAside(log).length <= KEPT_FILES, `${log}: more than seven files are kept`);
		const missing = Array.from(
			{ length: 60 },
			(_, index) => `third line ${String(index + 1)} `,
		).filter((line) => !text.includes(line));
		assert(missing.length === 0, `${log}: no line may get lost: ${missing.join()}`);
		assert(text.includes('third last line'), `${log}: the last line must be written`);
	});

	await runServer('flood', 300);
	forEachLog((log) => {
		const kept = movedAside(log);
		assert(kept.length === KEPT_FILES, `${log}: seven files are kept: ${kept.join()}`);
		assert(!readAll(log).includes('old 1'), `${log}: newer parts must push out the older ones`);
		assert(readAll(log).includes('flood last line'), `${log}: the newest part must be there`);
	});

	forEachLog((log) => writeFileSync(join(logsDir, log), 'x'.repeat(LIMIT_BYTES)));
	await runServer('fourth', 1);
	forEachLog((log) =>
		assert(!read(log).includes('x'), `${log}: a full log must be moved aside at the start`),
	);

	const day = 24 * 60 * 60 * 1000;
	const setAge = (file: string, days: number): void => {
		const time = new Date(Date.now() - days * day);
		utimesSync(join(logsDir, file), time, time);
	};
	forEachLog((log) => {
		for (const file of movedAside(log)) setAge(file, 2);
		setAge(log, 1);
	});
	await runServer('fifth', 1);
	forEachLog((log) => {
		assert(!read(log).includes('fourth'), `${log}: another day must start a new file`);
		assert(readAll(log).includes('fourth last line'), `${log}: the day before must be kept`);
		assert(movedAside(log).length <= KEPT_FILES, `${log}: more than seven files at the end`);
	});

	const all = readdirSync(logsDir);
	for (const file of all)
		assert(!read(file).includes(SECRET), `${file}: the secret must not be written`);
	assert(readAll('backend.log').includes('[REDACTED]'), 'control: the secret was printed');

	copyFileSync(join(import.meta.dir, 'clear-logs.ts'), join(root, 'scripts', 'clear-logs.ts'));
	Bun.spawnSync(['bun', join(root, 'scripts', 'clear-logs.ts')], { windowsHide: true });
	const left = readdirSync(logsDir);
	assert(
		left.sort().join() === [...FOREIGN].sort().join(),
		`clear-logs must remove all of ours and nothing else: ${left.join()}`,
	);
}

try {
	await main();
} finally {
	if (existsSync(root))
		rmSync(root, { force: true, maxRetries: 10, recursive: true, retryDelay: 200 });
}
if (failures.length > 0) {
	console.error(`[FAIL] detached log retention:\n - ${failures.join('\n - ')}`);
	exit(1);
}
console.log(`Detached log retention checks passed (${String(checks)} assertions).`);
