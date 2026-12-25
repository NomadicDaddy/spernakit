#!/usr/bin/env bun
/**
 * wait-for-http.ts
 * Readiness probe that polls an HTTP endpoint until it responds with 2xx.
 * Optionally monitors a Docker container for OOM kills and crashes. The timeout covers a request or a
 * Docker call that is still waiting; an answer after it doesn't count.
 *
 * Usage:
 *   bun scripts/wait-for-http.ts --url http://localhost:{port}/health --timeoutMs 60000 --intervalMs 1000
 *   bun scripts/wait-for-http.ts --url http://localhost:3330/api/v1/health --container spernakit-dev
 */

interface ParsedArgs {
	[key: string]: string | undefined;
}

function parseArgs(argv: string[]): ParsedArgs {
	const args: ParsedArgs = {};
	for (let i = 0; i < argv.length; i += 1) {
		const arg = argv[i];
		if (!arg || !arg.startsWith('--')) continue;
		const [key, value] = arg.slice(2).split('=');
		if (!key) continue;
		if (value !== undefined) {
			args[key] = value;
			continue;
		}
		const next = argv[i + 1];
		if (next && !next.startsWith('--')) {
			args[key] = next;
			i += 1;
			continue;
		}
		args[key] = '';
	}
	return args;
}

interface ContainerState {
	exitCode: number;
	oomKilled: boolean;
	restartCount: number;
	running: boolean;
}

const DOCKER_LOG_TAIL_LINES = 50;

/** How long the diagnostics may take once the wait is over. */
const DOCKER_LOG_TIMEOUT_MS = 10_000;

interface DockerResult {
	exitCode: number;
	stderr: string;
	stdout: string;
}

/**
 * Run a Docker command, and stop waiting for it after a time.
 *
 * @param args - The arguments after `docker`
 * @param timeoutMs - How long to wait
 * @returns What it printed, or null when it took too long
 */
async function runDocker(args: string[], timeoutMs: number): Promise<DockerResult | null> {
	const proc = Bun.spawn(['docker', ...args], { stderr: 'pipe', stdout: 'pipe' });
	const finished = Promise.all([
		proc.exited,
		new Response(proc.stderr).text(),
		new Response(proc.stdout).text(),
	]).then(([exitCode, stderr, stdout]) => ({ exitCode, stderr, stdout }));
	const result = await Promise.race([finished, Bun.sleep(timeoutMs).then(() => null)]);
	if (result === null) proc.kill();
	return result;
}

/**
 * Print a bounded Docker log tail without inspecting container configuration or environment.
 *
 * @param containerName - Docker container name or ID
 */
async function printContainerLogs(containerName: string): Promise<void> {
	console.error(
		`[wait-for-http] Last ${DOCKER_LOG_TAIL_LINES} Docker log lines for "${containerName}":`,
	);

	try {
		const result = await runDocker(
			['logs', '--tail', String(DOCKER_LOG_TAIL_LINES), containerName],
			DOCKER_LOG_TIMEOUT_MS,
		);
		if (result === null) {
			console.error('[wait-for-http] Docker log collection took too long.');
			return;
		}
		const output = [result.stdout.trim(), result.stderr.trim()].filter(Boolean).join('\n');
		if (output) console.error(output);
		if (result.exitCode !== 0) {
			console.error(
				`[wait-for-http] Docker log collection failed with exit code ${result.exitCode}.`,
			);
		}
	} catch (err: unknown) {
		const message = err instanceof Error ? err.message : String(err);
		console.error(`[wait-for-http] Docker log collection failed: ${message}`);
	}
}

/**
 * Inspect a Docker container's state for OOM kills, crashes, and restarts.
 *
 * @param containerName - Docker container name or ID
 * @param timeoutMs - How long the inspection may take
 * @returns Parsed container state, or null if inspection fails
 */
async function inspectContainer(
	containerName: string,
	timeoutMs: number,
): Promise<ContainerState | null> {
	try {
		const format =
			'{{.State.OOMKilled}} {{.State.ExitCode}} {{.RestartCount}} {{.State.Running}}';
		const result = await runDocker(['inspect', '--format', format, containerName], timeoutMs);
		if (result?.exitCode !== 0) return null;

		const parts = result.stdout.trim().split(' ');
		if (parts.length < 4) return null;

		return {
			exitCode: Number(parts[1]) || 0,
			oomKilled: parts[0] === 'true',
			restartCount: Number(parts[2]) || 0,
			running: parts[3] === 'true',
		};
	} catch {
		return null;
	}
}

/**
 * Check container health and abort with a diagnostic message if OOM-killed or crashed.
 *
 * @param containerName - Docker container name
 * @param timeoutMs - How long the inspection may take
 * @returns true if a fatal condition was detected (caller should exit)
 */
async function checkContainerHealth(containerName: string, timeoutMs: number): Promise<boolean> {
	const state = await inspectContainer(containerName, timeoutMs);
	if (!state) return false;

	if (state.oomKilled) {
		console.error(
			`[wait-for-http] FATAL: Container "${containerName}" was OOM-killed` +
				` (exit code: ${state.exitCode}).` +
				' The process exceeded the container memory limit.' +
				' Check for unbounded memory allocation (large file reads, uncapped collections, etc).',
		);
		await printContainerLogs(containerName);
		return true;
	}

	if (!state.running && state.exitCode !== 0) {
		const exitReason =
			state.exitCode === 137 ? ' This typically indicates an OOM kill by the kernel.' : '';
		console.error(
			`[wait-for-http] FATAL: Container "${containerName}" exited with code` +
				` ${state.exitCode}.${exitReason}`,
		);
		await printContainerLogs(containerName);
		return true;
	}

	if (state.restartCount > 0) {
		console.error(
			`[wait-for-http] WARNING: Container "${containerName}" has restarted` +
				` ${state.restartCount} time(s) (exit code: ${state.exitCode}).` +
				' The container may be crash-looping.',
		);
	}

	return false;
}

/**
 * Ask the endpoint once.
 *
 * @param url - The endpoint
 * @param remainingMs - The time left before the deadline
 * @returns true when it answered 2xx in time
 */
async function isReady(url: string, remainingMs: () => number): Promise<boolean> {
	try {
		const signal = AbortSignal.timeout(Math.max(1, Math.ceil(remainingMs())));
		const res = await fetch(url, { method: 'GET', signal });
		if (res.ok && remainingMs() > 0) {
			console.log(`[wait-for-http] Ready: ${url} responded with ${res.status}`);
			return true;
		}
		console.log(
			`[wait-for-http] Not ready yet: ${url} responded with ${res.status} ${res.statusText}`,
		);
	} catch (err) {
		const message = err instanceof Error ? err.message : String(err);
		console.log(`[wait-for-http] Error: ${message}`);
	}
	return false;
}

async function main(): Promise<void> {
	const argv = process.argv.slice(2);
	const args = parseArgs(argv);

	const url = args['url'];
	if (!url) {
		console.error(
			'[wait-for-http] Missing required --url argument (e.g. --url http://localhost:{port}/health)',
		);
		process.exit(1);
	}

	const containerName = args['container'];
	const timeoutMsRaw = args['timeoutMs'];
	const intervalMsRaw = args['intervalMs'];
	const timeoutMs = timeoutMsRaw ? Number(timeoutMsRaw) || 60000 : 60000;
	const intervalMs = intervalMsRaw ? Number(intervalMsRaw) || 1000 : 1000;

	const deadline = performance.now() + timeoutMs;
	const remainingMs = (): number => deadline - performance.now();
	const containerInfo = containerName ? `, container: ${containerName}` : '';
	console.log(
		`[wait-for-http] Waiting for ${url} (timeout ${timeoutMs}ms, interval ${intervalMs}ms${containerInfo})`,
	);

	while (remainingMs() > 0) {
		if (await isReady(url, remainingMs)) process.exit(0);

		if (containerName) {
			const fatal = await checkContainerHealth(containerName, Math.max(1, remainingMs()));
			if (fatal) process.exit(1);
		}

		await Bun.sleep(Math.max(0, Math.min(intervalMs, remainingMs())));
	}

	const timedOutContainer = containerName ? ` (container: "${containerName}")` : '';
	console.error(
		`[wait-for-http] Timed out waiting for ${url} after ${timeoutMs}ms${timedOutContainer}`,
	);
	if (containerName) await printContainerLogs(containerName);
	process.exit(1);
}

main().catch((err: unknown) => {
	console.error('[wait-for-http] Fatal error:', err);
	process.exit(1);
});
