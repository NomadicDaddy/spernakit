/** Checks who counts as the owner of a port, used by test-wait-for-port.ts. */
import net from 'node:net';

import { waitForService } from './launch-wait.ts';
import { isProcessAlive, recordedProcesses, removePidFile } from './pid-files.ts';
import { describePortHolder, isPortFree } from './port-holder.ts';
import {
	findListeners,
	parseLinuxListeningSockets,
	parseLsofListeners,
	parseWindowsListeners,
} from './port-listeners.ts';
import { processStart } from './process-start.ts';
import { stopService } from './stop-service.ts';

export interface PortHolderContext {
	assert: (condition: boolean, message: string) => void;
	freePort: () => Promise<number>;
	logsDir: string;
}

function checkParsers(assert: PortHolderContext['assert']): void {
	const windows = [
		'  Proto  Local Address          Foreign Address        State           PID',
		'  TCP    0.0.0.0:3331           0.0.0.0:0              ABHÖREN         0',
		'  TCP    0.0.0.0:3331           0.0.0.0:0              ABHÖREN         41',
		'  TCP    [::]:3331              [::]:0                 LISTENING       41',
		'  TCP    127.0.0.1:3331         127.0.0.1:50000        ESTABLISHED     42',
		'  TCP    0.0.0.0:13331          0.0.0.0:0              LISTENING       43',
	].join('\r\n');
	assert(
		parseWindowsListeners(windows, 3331).join() === '41',
		'netstat: only a listener on this very port counts, in any language, and process 0 never',
	);
	assert(
		parseLsofListeners(`0\n-1\n1.5\n\n${String(process.pid)}\n`).join() === String(process.pid),
		'lsof: only a positive whole number is a process',
	);
	const linux = [
		'  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode',
		'   0: 0100007F:0D03 00000000:0000 0A 00000000:00000000 00:00000000 00000000     0        0 77 1',
		'   1: 0100007F:0D03 0100007F:C350 01 00000000:00000000 00:00000000 00000000     0        0 78 1',
		'   2: 0100007F:0D04 00000000:0000 0A 00000000:00000000 00:00000000 00000000     0        0 79 1',
	].join('\n');
	assert(
		parseLinuxListeningSockets(linux, 3331).join() === '77',
		'/proc/net/tcp: only a socket that waits for connections on this port counts',
	);
}

/** Signal 0 refused with EPERM says that the process is there; only ESRCH says that it isn't. */
function checkLiveness(assert: PortHolderContext['assert']): void {
	const kill = process.kill.bind(process);
	const answer = (code: string) => {
		process.kill = () => {
			throw Object.assign(new Error(code), { code });
		};
		try {
			return isProcessAlive(process.pid);
		} finally {
			process.kill = kill;
		}
	};
	assert(answer('EPERM'), 'a process that we may not signal must count as running');
	assert(!answer('ESRCH'), 'a process that is not there must count as ended');
}

export async function checkPortHolders(context: PortHolderContext): Promise<void> {
	const { assert, freePort, logsDir } = context;
	checkParsers(assert);
	checkLiveness(assert);

	const port = await freePort();
	assert(await isPortFree(port), 'a port that nothing listens on must be free');
	assert(findListeners(port).length === 0, 'a free port must have no listener');

	// This process plays the other program. It accepts a connection and says nothing, unlike HTTP.
	const other = net.createServer();
	await new Promise<void>((done) => other.listen(port, '127.0.0.1', done));
	const launched = Bun.spawn([process.execPath, '-e', 'setInterval(() => {}, 1000)'], {
		stderr: 'ignore',
		stdout: 'ignore',
		windowsHide: true,
	});
	const service = { name: 'backend', pid: launched.pid, start: processStart(launched.pid) };
	const options = { label: 'Own', logsDir, port, timeoutMs: 1_500 };
	try {
		assert(!(await isPortFree(port)), 'a program that says nothing must hold its port');
		assert(
			findListeners(port).join() === String(process.pid),
			"the port's listener must be found",
		);
		assert(
			(await waitForService(service, options)) === 'occupied',
			"another program's port must never count as ours",
		);
		assert(recordedProcesses(logsDir, 'backend').length === 0, 'and it must not be recorded');

		const setting = 'server.backendPort in config/app.json';
		const named = describePortHolder({ port, setting });
		for (const part of [String(port), `(PID ${String(process.pid)})`, 'bun', setting])
			assert(named.includes(part), `the message must hold "${part}": ${named}`);
		const unread = { findPids: () => [], port, setting };
		assert(
			describePortHolder(unread).includes("can't be read"),
			"a program that can't be read must be reported as such",
		);
		const own = describePortHolder({ ...unread, launchedPid: launched.pid });
		assert(
			own.includes('What was launched is stopped') && !own.includes("isn't stopped"),
			`after a launch, the message must not say that the server is left alone: ${own}`,
		);
		const stopped = await stopService({ ...unread, logsDir, name: 'backend' });
		assert(
			stopped.occupied && !stopped.killed,
			"stop must refuse a port whose owner can't be read",
		);
	} finally {
		launched.kill();
		await launched.exited;
	}

	// The same port, now ours. While its owner can't be read, the wait must not end well.
	const own = { name: 'backend', pid: process.pid, start: processStart(process.pid) };
	const blind = await waitForService(own, { ...options, findListener: () => null });
	assert(blind === 'occupied', "a listener that can't be read must never count as ours");
	assert((await waitForService(own, options)) === 'listening', 'our own listener must count');
	assert(
		recordedProcesses(logsDir, 'backend')[0]?.pid === process.pid,
		'and it must be recorded',
	);
	removePidFile(logsDir, 'backend');
	await new Promise<void>((done) => other.close(() => done()));
}
