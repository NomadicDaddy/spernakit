#!/usr/bin/env bun
/**
 * Background Server Launcher
 *
 * Starts both backend and frontend servers as detached background processes.
 * Output is redirected to rotating log files in the /logs directory.
 * PID files are written for reliable process management by stop.ts.
 * Starts nothing while another program has one of the ports, and reports success only when the
 * servers it launched listen there themselves.
 *
 * Usage:
 *   bun scripts/start.ts          # Start both services
 *   bun scripts/start.ts --check  # Run check-application before starting
 */
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { type LaunchResult, waitForService } from './lib/process/launch-wait.ts';
import { watchMigrationLock } from './lib/process/migration-wait.ts';
import { isProcessAlive, readPidFile } from './lib/process/pid-files.ts';
import { describePortHolder, isPortFree } from './lib/process/port-holder.ts';
import { PORT_CHECK_TIMEOUT_MS } from './lib/process/ports.ts';
import { spawnBackground } from './lib/process/spawn-background.ts';
import { type LaunchedService, stopLaunched } from './lib/process/stop-launched.ts';
import { loadJsonConfig } from './load-json-config.ts';

const rootDir = path.resolve(import.meta.dirname, '..');
const logsDir = path.join(rootDir, 'logs');

// Parse arguments
const { values } = parseArgs({
	args: process.argv.slice(2),
	options: {
		check: { default: false, type: 'boolean' },
		preview: { default: false, type: 'boolean' },
	},
	strict: true,
});

// Ensure logs directory exists
if (!fs.existsSync(logsDir)) {
	fs.mkdirSync(logsDir, { recursive: true });
}

// Load config
const { appSlug, config, configPath } = loadJsonConfig(rootDir);
const backendPort = config.server?.backendPort ?? 3331;
const frontendPort = config.server?.frontendPort ?? 3330;

// Run check-application if requested
if (values.check) {
	const checkResult = Bun.spawnSync(['bun', 'run', 'check-application'], {
		cwd: rootDir,
		stdio: ['inherit', 'inherit', 'inherit'],
	});
	if (checkResult.exitCode !== 0) {
		process.exit(checkResult.exitCode ?? 1);
	}
}

// Report a stale backend PID before stop.ts performs cleanup. --from-start makes
// stale backend or frontend PID files recoverable within this start attempt.
const existingBackendPid = readPidFile(logsDir, 'backend');
if (existingBackendPid !== null && !isProcessAlive(existingBackendPid)) {
	console.log(
		`⚠ Found stale backend.pid (PID ${existingBackendPid}) — previous backend exited silently. Check logs/backend.error.log.`,
	);
}

// Stop what an earlier start of this checkout left. It fails when anything else has a port.
const stopResult = Bun.spawnSync(['bun', 'run', 'stop', '--', '--from-start'], {
	cwd: rootDir,
	stdio: ['inherit', 'inherit', 'inherit'],
});
if (stopResult.exitCode !== 0) {
	console.error('❌ Nothing was started: the ports have to be free first.');
	process.exit(1);
}

console.log(`\n🚀 Starting ${appSlug} in background mode...`);
console.log(`   Logs directory: ${logsDir}`);

/** Stop what this run launched, and leave with a failure. Each one says how it went. */
function giveUp(...launched: LaunchedService[]): never {
	for (const service of launched) stopLaunched(logsDir, service);
	process.exit(1);
}

/**
 * Explain why a service never listened. A crash and a slow start used to share one message, and
 * the slow case killed a healthy process before it had written a log line, so its empty logs
 * pointed nowhere.
 */
async function reportStartFailure(
	label: string,
	result: Exclude<LaunchResult, 'listening'>,
	service: LaunchedService,
	port: number,
): Promise<void> {
	const waited = `${String(PORT_CHECK_TIMEOUT_MS / 1000)}s`;
	if (result === 'exited') {
		console.error(`   ❌ ${label} exited before it started listening`);
	} else if (result === 'occupied') {
		console.error(
			`   ❌ Port ${String(port)} answers, but ${label} wasn't confirmed as its server in ${waited}`,
		);
	} else {
		console.error(`   ❌ ${label} was still starting after ${waited}; stopping it`);
		console.error(
			'   (Its logs can be empty: nothing is written until its modules finish loading.)',
		);
	}
	// Another program can take the port between the first check and the launch.
	if (!(await isPortFree(port))) {
		const setting = `server.${service.name}Port in ${configPath}`;
		console.error(describePortHolder({ launchedPid: service.pid, port, setting }));
	}
	console.error(`   Check logs at ${logsDir}/${service.name}.error.log`);
}

// Start backend
const backendLaunchedAt = new Date();
const backend = spawnBackground(
	logsDir,
	'backend',
	'bun',
	['src/app.ts'],
	path.join(rootDir, 'backend'),
);

if (!backend) {
	console.error('   ❌ Failed to spawn backend process');
	process.exit(1);
}

console.log(`   ✓ Backend spawned (PID: ${backend.pid}, port: ${backendPort})`);
console.log(`   Waiting for backend to be ready...`);

const backendWait = await waitForService(backend, {
	isUpdating: watchMigrationLock(rootDir, config.database, backend.pid, backendLaunchedAt),
	label: 'Backend',
	logsDir,
	onUpdating: (seconds) => {
		console.log(`   The database is still being updated (${String(seconds)}s). Don't stop it.`);
	},
	port: backendPort,
});
if (backendWait !== 'listening') {
	await reportStartFailure('Backend', backendWait, backend, backendPort);
	giveUp(backend);
}

// Start frontend
const frontend = spawnBackground(
	logsDir,
	'frontend',
	'bun',
	values.preview
		? ['x', 'vite', 'preview', '--host', '127.0.0.1', '--port', String(frontendPort)]
		: ['run', 'dev'],
	path.join(rootDir, 'frontend'),
);

if (!frontend) {
	console.error('   ❌ Failed to spawn frontend process');
	giveUp(backend);
}

console.log(`   ✓ Frontend spawned (PID: ${frontend.pid}, port: ${frontendPort})`);
console.log(`   Waiting for frontend to be ready...`);

const frontendWait = await waitForService(frontend, {
	label: 'Frontend',
	logsDir,
	port: frontendPort,
});
if (frontendWait !== 'listening') {
	await reportStartFailure('Frontend', frontendWait, frontend, frontendPort);
	giveUp(frontend, backend);
}

console.log(`\n✅ ${appSlug} is running in the background.`);
console.log(`   Backend:  http://localhost:${backendPort}`);
console.log(`   Frontend: http://localhost:${frontendPort}`);
console.log(`   Logs:     ${logsDir}/`);
console.log(`   Stop:     bun run stop`);
