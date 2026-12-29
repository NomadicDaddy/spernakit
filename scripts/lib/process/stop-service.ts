/** Stop one local service: the processes that were recorded when it started, and nothing else. */
import { killProcess } from './kill.ts';
import {
	isProcessAlive,
	readPidFileOrCleanup,
	recordedProcesses,
	removePidFile,
} from './pid-files.ts';
import { describePortHolder, isPortFree } from './port-holder.ts';
import { isSameProcess } from './process-start.ts';

/** How long the port of a server or a container that was just stopped may take to close. */
const PORT_RELEASE_MS = 3_000;

export interface StopServiceOptions {
	findPids?: (port: number) => number[];
	kill?: (pid: number, label: string) => boolean;
	logsDir: string;
	name: string;
	port: number;
	/** Where the port is set, for the message that names another program on it. */
	setting: string;
}

export interface StopServiceResult {
	failed: boolean;
	killed: boolean;
	/** Something that isn't recorded as ours still has the port. */
	occupied: boolean;
	stalePid: boolean;
}

export async function stopService(options: StopServiceOptions): Promise<StopServiceResult> {
	const { findPids, kill = killProcess, logsDir, name, port, setting } = options;
	const result = { failed: false, killed: false, occupied: false, stalePid: false };
	const filePid = readPidFileOrCleanup(logsDir, name);
	const recorded = recordedProcesses(logsDir, name);

	for (const service of recorded) {
		// The server usually ends together with the process that was launched for it.
		if (!isSameProcess(service)) continue;
		console.log(`   Found ${name} (PID: ${String(service.pid)})`);
		if (kill(service.pid, `${name} port ${String(port)}`)) result.killed = true;
		else if (isProcessAlive(service.pid)) result.failed = true;
	}
	if (filePid !== null && recorded.length === 0) {
		const why = isProcessAlive(filePid) ? 'has no matching start record' : 'is not running';
		console.log(`   ⚠ Stale PID file for ${name}: PID ${String(filePid)} ${why}`);
		result.stalePid = true;
	}

	result.occupied = !(await isPortFree(port, PORT_RELEASE_MS));
	if (result.occupied)
		console.error(
			describePortHolder({ filePid, port, setting, ...(findPids ? { findPids } : {}) }),
		);
	// Kept while something may still run: the next stop needs the record, and the message the number.
	if (!result.failed && !result.occupied) removePidFile(logsDir, name);
	return result;
}
