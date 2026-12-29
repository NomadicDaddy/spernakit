/**
 * Two requests to stop, one right after the other: `stop` may ask a server that its launcher has
 * asked already, and people press Ctrl+C twice. The backend's own shutdown has to run once and end
 * with exit code 0. For test-scheduler-catch-up.ts.
 *
 * It starts the real backend on a throwaway database. The signals are emitted inside that process,
 * because Windows ends a process instead of asking it.
 */
import { join } from 'node:path';

import { candidatePort } from './regression/backend.ts';
import { createRun, removeRun, REPO_ROOT, writeConfig } from './regression/instance.ts';
import { scrubbedEnv } from './regression/scrubbed-env.ts';

type Assert = (condition: boolean, message: string) => void;

function countOf(text: string, part: string): number {
	return text.split(part).length - 1;
}

/** Start the backend, ask it to stop twice, and count what it did. */
async function shutdownTwiceCase(assert: Assert): Promise<void> {
	const run = createRun();
	try {
		writeConfig(run, candidatePort(), 'http://127.0.0.1:1', 'shutdown.db');
		const appPath = join(REPO_ROOT, 'backend', 'src', 'app.ts');
		const script = `const { startBackend } = await import(${JSON.stringify(appPath)});
await startBackend(${JSON.stringify(run.configDir)});
process.emit('SIGTERM');
process.emit('SIGINT');
await Bun.sleep(20_000);
process.exit(9);`;
		const child = Bun.spawn(['bun', '-e', script], {
			cwd: run.dir,
			env: scrubbedEnv(),
			stderr: 'pipe',
			stdout: 'pipe',
			windowsHide: true,
		});
		const [code, stdout, stderr] = await Promise.all([
			child.exited,
			new Response(child.stdout).text(),
			new Response(child.stderr).text(),
		]);
		const log = `${stdout}${stderr}`;
		const started = countOf(log, 'Received shutdown signal');
		const closed = countOf(log, 'WebSocket connections closed');
		assert(started === 1, `two requests to stop: one shutdown starts, got ${String(started)}`);
		assert(closed === 1, `two requests to stop: one closes the app, got ${String(closed)}`);
		assert(code === 0, `two requests to stop: exit code 0, got ${String(code)}: ${stderr}`);
	} finally {
		for (const path of removeRun(run)) console.warn(`[WARN] left behind: ${path}`);
	}
}

export { shutdownTwiceCase };
