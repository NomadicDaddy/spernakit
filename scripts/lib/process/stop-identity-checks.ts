/**
 * Checks that stop ends only the process a PID file was written for, used by test-wait-for-port.ts.
 *
 * Process numbers are handed out again, and a reboot makes every saved one stale, so a PID file can
 * name a program that has nothing to do with this app.
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { isProcessAlive, killProcessByPidFile, writePidFile } from './pid-files.ts';
import { stopService } from './stop-service.ts';

export interface StopIdentityContext {
	assert: (condition: boolean, message: string) => void;
	logsDir: string;
	/** A port nothing listens on, so only the PID file can lead stop to a process. */
	port: number;
}

function bystander(): Bun.Subprocess {
	return Bun.spawn([process.execPath, '-e', 'setInterval(() => {}, 1000)'], {
		stderr: 'ignore',
		stdout: 'ignore',
		windowsHide: true,
	});
}

export async function checkStopIdentity(context: StopIdentityContext): Promise<void> {
	const { assert, logsDir, port } = context;
	const pidFile = join(logsDir, 'backend.pid');
	const startFile = join(logsDir, 'backend.start.pid');
	const stop = () => stopService({ findPidOnPort: () => null, logsDir, name: 'backend', port });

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

		writeFileSync(pidFile, String(other.pid));
		killProcessByPidFile(logsDir, 'backend');
		await Bun.sleep(200);
		assert(isProcessAlive(other.pid), 'a failed start must not end an unrelated process');

		// The recorded process itself is still stopped.
		writePidFile(logsDir, 'backend', other.pid);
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
