/**
 * Checks that stop ends only the process a PID file was written for, used by test-wait-for-port.ts.
 *
 * Process numbers are handed out again, and a reboot makes every saved one stale, so a PID file can
 * name a program that has nothing to do with this app.
 */
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { isProcessAlive, writePidFile } from './pid-files.ts';
import { waitForPort } from './ports.ts';
import { spawnBackground } from './spawn-background.ts';
import { stopLaunched } from './stop-launched.ts';
import { stopService } from './stop-service.ts';

export interface StopIdentityContext {
	assert: (condition: boolean, message: string) => void;
	logsDir: string;
	/** A port nothing listens on. */
	port: number;
}

function bystander(): Bun.Subprocess {
	return Bun.spawn([process.execPath, '-e', 'setInterval(() => {}, 1000)'], {
		stderr: 'ignore',
		stdout: 'ignore',
		windowsHide: true,
	});
}

/**
 * What start.ts does when a service misses its wait: the server is a child of the process it
 * launched, and it has to end too.
 */
export async function checkFailedStart({ assert, logsDir, port }: StopIdentityContext) {
	const pidOut = join(logsDir, 'server.txt');
	const server =
		"require('node:fs').writeFileSync(process.argv[1], String(process.pid)); setTimeout(() => {}, 60000)";
	const launched = spawnBackground(logsDir, 'frontend', 'bun', ['-e', server, pidOut], logsDir);
	assert(typeof launched?.start === 'string', 'the launch must record when its process started');
	if (launched === null) return;
	const wait = await waitForPort(port, 'Slow frontend', {
		isAlive: () => isProcessAlive(launched.pid) && !existsSync(pidOut),
		timeoutMs: 20_000,
	});
	assert(wait === 'exited', `the server must start without listening, got ${wait}`);
	await Bun.sleep(100);
	const serverPid = Number(readFileSync(pidOut, 'utf8'));
	assert(
		serverPid !== launched.pid && isProcessAlive(serverPid),
		'control: the server is a live process of its own',
	);
	const stopping = Date.now();
	assert(stopLaunched(logsDir, launched), 'the failed start must be reported as stopped');
	assert(
		Date.now() - stopping < 10_000,
		'an ended process must not be waited out to a forced kill',
	);
	const deadline = Date.now() + 5_000;
	while (isProcessAlive(serverPid) && Date.now() < deadline) await Bun.sleep(100);
	assert(!isProcessAlive(serverPid), 'the server under the launched process must end too');
	assert(!isProcessAlive(launched.pid), 'the launched process must end');
	assert(!existsSync(join(logsDir, 'frontend.pid')), 'its PID file must be removed');
	for (const file of ['frontend.log', 'frontend.error.log', 'server.txt']) {
		rmSync(join(logsDir, file), { force: true });
	}
}

export async function checkStopIdentity(context: StopIdentityContext): Promise<void> {
	const { assert, logsDir, port } = context;
	const pidFile = join(logsDir, 'backend.pid');
	const startFile = join(logsDir, 'backend.start.pid');
	const options = { logsDir, name: 'backend', port, setting: 'server.backendPort' };
	const stop = () => stopService(options);

	const other = bystander();
	try {
		// The number alone, as a launcher that recorded no start left it.
		writeFileSync(pidFile, String(other.pid));
		const bare = await stop();
		assert(isProcessAlive(other.pid), 'a PID file with no start must not end the process');
		assert(bare.stalePid && !bare.killed && !bare.failed, 'it must be reported as stale');
		assert(!existsSync(pidFile), 'the stale PID file must be removed');

		// The number of a process that started at another time than the one recorded.
		writePidFile(logsDir, 'backend', other.pid);
		assert(
			readFileSync(pidFile, 'utf8') === String(other.pid),
			'the PID file must hold only the number, which aidd reads',
		);
		const recorded = readFileSync(startFile, 'utf8');
		assert(recorded.startsWith(`${other.pid} `), 'the start must be recorded beside it');
		writeFileSync(startFile, `${recorded}0`);
		const reused = await stop();
		assert(isProcessAlive(other.pid), 'a reused process number must not end its new owner');
		assert(reused.stalePid && !reused.killed, 'a reused number must be reported as stale');

		assert(
			stopLaunched(logsDir, { name: 'backend', pid: other.pid, start: '1' }),
			'a launched process that is gone counts as stopped',
		);
		assert(
			!stopLaunched(logsDir, { name: 'backend', pid: other.pid, start: null }),
			'a process that may not be the launched one must not be reported as stopped',
		);
		await Bun.sleep(200);
		assert(isProcessAlive(other.pid), 'a failed start must not end an unrelated process');

		// One that can't be ended is a failure, and stays recorded for the next attempt.
		writePidFile(logsDir, 'backend', other.pid);
		const refused = await stopService({ ...options, kill: () => false });
		assert(
			refused.failed && !refused.killed,
			'a refused kill of a live process must fail stop',
		);
		assert(existsSync(startFile), 'a process that may still run must stay recorded');

		// The recorded process itself is still stopped.
		const own = await stop();
		assert(own.killed && !own.stalePid, 'the recorded process must be stopped');
		const exited = await Promise.race([
			other.exited.then(() => true),
			Bun.sleep(5_000).then(() => false),
		]);
		assert(exited, 'the recorded process must exit');
		assert(readdirSync(logsDir).length === 0, 'stop must leave no PID or start file behind');
	} finally {
		if (isProcessAlive(other.pid)) other.kill();
		await other.exited;
	}
}
