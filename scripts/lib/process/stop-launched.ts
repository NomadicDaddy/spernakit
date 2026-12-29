/** Stop a service that this run launched and that never came up. */
import { killProcess } from './kill.ts';
import { isProcessAlive, removePidFile } from './pid-files.ts';
import { type ProcessIdentity, processStart } from './process-start.ts';

/** What a launcher started. Kept in memory, so no PID file can point it at anything else. */
export interface LaunchedService extends ProcessIdentity {
	/** The process that listens on the port, once it does: often one beneath the launched one. */
	listener?: ProcessIdentity;
	name: string;
}

function end({ pid, start }: ProcessIdentity, name: string): boolean {
	const current = processStart(pid);
	const ours = start !== null && current === start;
	// Another start under this number means that ours has ended and the number was given out again.
	const ended = !isProcessAlive(pid) || (start !== null && current !== null && !ours);
	if (ended || (ours && (killProcess(pid, name) || !isProcessAlive(pid)))) return true;
	console.error(`   ⚠ The ${name} process ${String(pid)} may still be running`);
	return false;
}

/**
 * End the launched process, everything under it and its server, and say so if that didn't work. The
 * PID file stays when something may still run, so `bun run stop` can find it.
 * @returns Whether nothing of the launch is left
 */
export function stopLaunched(logsDir: string, service: LaunchedService): boolean {
	const processes = [service, ...(service.listener ? [service.listener] : [])];
	const stopped = processes.map((one) => end(one, service.name)).every(Boolean);
	if (stopped) removePidFile(logsDir, service.name);
	return stopped;
}
