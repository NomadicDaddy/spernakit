/** Stop a service that this run of start.ts launched and that never came up. */
import { killProcess } from './kill.ts';
import { isUncollected, removePidFile } from './pid-files.ts';
import { processStart } from './process-start.ts';

/** What spawnBackground started. Kept in memory, so no PID file can point it at anything else. */
export interface LaunchedService {
	name: string;
	pid: number;
	/** When the process started (process-start.ts), or null when that can't be read. */
	start: null | string;
}

/** Gone: no such process, or an ended one nobody collected. One we may not signal is still there. */
function isGone(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return isUncollected(pid);
	} catch (err) {
		return (err as NodeJS.ErrnoException).code === 'ESRCH';
	}
}

/**
 * End the launched process and everything under it, and say so if that didn't work. The PID file
 * stays when something may still run, so `bun run stop` can find it.
 * @returns Whether nothing of the launch is left
 */
export function stopLaunched(logsDir: string, service: LaunchedService): boolean {
	const { name, pid, start } = service;
	const current = processStart(pid);
	const ours = start !== null && current === start;
	// Another start under this number means that ours has ended and the number was given out again.
	const ended = isGone(pid) || (start !== null && current !== null && !ours);
	const stopped = ended || (ours && (killProcess(pid, name) || isGone(pid)));
	if (stopped) removePidFile(logsDir, name);
	else console.error(`   ⚠ The ${name} process ${String(pid)} may still be running`);
	return stopped;
}
