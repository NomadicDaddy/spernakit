/**
 * Checks that start.ts waits for a database update of the backend it launched, used by
 * test-wait-for-port.ts. A real process beneath the launched one takes the real lock.
 */
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { buildOsChildEnv } from '../../../backend/src/config/configSecrets.ts';
import { watchMigrationLock } from './migration-wait.ts';
import { isProcessAlive } from './pid-files.ts';
import { PORT_CHECK_INTERVAL_MS, type PortWaitResult, waitForPort } from './ports.ts';

type Assert = (condition: boolean, message: string) => void;

interface UpdateContext {
	assert: Assert;
	freePort: () => Promise<number>;
}

/** The limit in these checks, and an update that takes well over twice as long. */
const LIMIT_MS = 1_500;
const UPDATE_MS = 6_000;
const LAUNCH_MS = 30_000;
/** The wait looks at the lock only so often: a pause and one connection attempt lie between. */
const LOOK_MS = 2 * PORT_CHECK_INTERVAL_MS;
const DATABASE = { dialect: 'sqlite', url: 'file:./data/app.db' };
const LOCK_MODULE = resolve(import.meta.dirname, '../../../backend/src/db/migrate/lock.ts');

/** Takes the lock, holds it, releases it, and then listens, or not when the port is 0. */
const SERVER = `
const { acquireMigrationLock } = await import(process.argv[1]);
const lock = acquireMigrationLock(process.argv[2]);
await Bun.sleep(Number(process.argv[3]));
lock.release();
const port = Number(process.argv[4]);
if (port > 0) Bun.serve({ fetch: () => new Response('ok'), hostname: '127.0.0.1', port });
else setTimeout(() => {}, 60_000);
`;
/** What start.ts launches is a supervisor, and the server is its child. */
const SUPERVISOR = `
const child = Bun.spawn([process.execPath, '-e', ...process.argv.slice(1)], { windowsHide: true });
process.on('SIGTERM', () => child.kill());
process.exitCode = await child.exited;
`;

function makeRoot(): string {
	const root = mkdtempSync(join(tmpdir(), 'spernakit-update-wait-'));
	mkdirSync(join(root, 'data'));
	return root;
}

/** Two Bun starts on a busy machine can take longer than the limit, so the wait begins here. */
async function waitForLock(path: string): Promise<void> {
	const deadline = Date.now() + LAUNCH_MS;
	while (!existsSync(path) && Date.now() < deadline) await Bun.sleep(20);
}

/**
 * Launch a server whose update holds the lock, and wait for it as start.ts does.
 * @returns The result, the announcements, and the time since the lock was there
 */
async function waitForUpdate(
	port: number,
	listens: boolean,
): Promise<{ elapsed: number; notices: number[]; result: PortWaitResult }> {
	const root = makeRoot();
	const dbPath = join(root, 'data', 'app.db');
	const launchedAt = new Date();
	const launched = Bun.spawn(
		[
			process.execPath,
			'-e',
			SUPERVISOR,
			SERVER,
			LOCK_MODULE,
			dbPath,
			String(UPDATE_MS),
			String(listens ? port : 0),
		],
		{ env: buildOsChildEnv(), stderr: 'ignore', stdout: 'ignore', windowsHide: true },
	);
	const notices: number[] = [];
	try {
		await waitForLock(`${dbPath}.migrate.lock`);
		const lockedAt = Date.now();
		const result = await waitForPort(port, 'Updating', {
			isAlive: () => isProcessAlive(launched.pid),
			isUpdating: watchMigrationLock(root, DATABASE, launched.pid, launchedAt),
			onUpdating: (seconds) => notices.push(seconds),
			timeoutMs: LIMIT_MS,
		});
		return { elapsed: Date.now() - lockedAt, notices, result };
	} finally {
		if (process.platform === 'win32') {
			Bun.spawnSync(['taskkill', '/T', '/F', '/PID', String(launched.pid)], {
				windowsHide: true,
			});
		} else launched.kill();
		await launched.exited;
		rmSync(root, { force: true, recursive: true });
	}
}

/** Wait with a lock file that lies there from the start and that this start must not count. */
async function waitBesideForeignLock(
	context: UpdateContext,
	label: string,
	lock: { file: string; text: string },
	launchedPid: number,
): Promise<void> {
	const root = makeRoot();
	writeFileSync(join(root, 'data', lock.file), lock.text);
	const started = Date.now();
	const result = await waitForPort(await context.freePort(), label, {
		isAlive: () => true,
		isUpdating: watchMigrationLock(root, DATABASE, launchedPid, new Date(started)),
		timeoutMs: LIMIT_MS,
	});
	const elapsed = Date.now() - started;
	rmSync(root, { force: true, recursive: true });
	context.assert(
		result === 'timeout' && elapsed < LIMIT_MS + 2_000,
		`${label} must leave the limit in force, got ${result} after ${String(elapsed)} ms`,
	);
}

export async function checkUpdateWait(context: UpdateContext): Promise<void> {
	const { assert, freePort } = context;
	const later = new Date(Date.now() + 60_000).toISOString();
	const earlier = new Date(Date.now() - 60_000).toISOString();
	const own = String(process.pid);
	const lockFile = 'app.db.migrate.lock';
	const [listening, silent] = await Promise.all([
		waitForUpdate(await freePort(), true),
		waitForUpdate(await freePort(), false),
		// The parent of this test is alive, but not beneath it.
		waitBesideForeignLock(
			context,
			'the lock of another process',
			{ file: lockFile, text: `pid ${String(process.ppid)} since ${later}` },
			process.pid,
		),
		waitBesideForeignLock(
			context,
			'a lock from before the launch',
			{ file: lockFile, text: `pid ${own} since ${earlier}` },
			process.pid,
		),
		waitBesideForeignLock(
			context,
			'a lock beside another database',
			{ file: 'other.db.migrate.lock', text: `pid ${own} since ${later}` },
			process.pid,
		),
		waitBesideForeignLock(
			context,
			'a lock that names nobody',
			{ file: lockFile, text: 'someone' },
			process.pid,
		),
	]);

	assert(
		listening.result === 'listening' && listening.elapsed >= UPDATE_MS - LOOK_MS,
		`an update longer than the limit must be waited out, got ${listening.result} after ${String(listening.elapsed)} ms`,
	);
	assert(
		listening.notices.length >= 2,
		`a long update must be announced once per limit, got ${JSON.stringify(listening.notices)}`,
	);
	assert(
		silent.result === 'timeout' &&
			silent.elapsed >= UPDATE_MS + LIMIT_MS - LOOK_MS &&
			silent.elapsed < UPDATE_MS + LIMIT_MS + LAUNCH_MS,
		`after the update the usual limit must hold, got ${silent.result} after ${String(silent.elapsed)} ms`,
	);
}
