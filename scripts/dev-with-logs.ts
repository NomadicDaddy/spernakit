#!/usr/bin/env bun
/**
 * Development server launcher with log file rotation
 *
 * This script starts both backend and frontend servers and copies their output to rotating log
 * files in the /logs directory. With --quick (`bun run dev:quick`) it writes no log files.
 *
 * Features:
 * - Automatic log rotation (daily or when file reaches 10MB)
 * - Keeps last 7 days of logs
 * - Graceful shutdown handling
 * - Records each server for stop.ts, and stops when another program answers on a server's port
 * - Color-coded console output
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { RotatingLog, type RotationReport } from './lib/process/dev-log-rotation.ts';
import { waitForService } from './lib/process/launch-wait.ts';
import { recordedProcesses, removePidFile, writePidFile } from './lib/process/pid-files.ts';
import { describePortHolder, isPortFree } from './lib/process/port-holder.ts';
import {
	collectConfiguredSecrets,
	redactText,
	SecretScrubber,
} from './lib/process/secret-scrubber.ts';
import { type LaunchedService, stopLaunched } from './lib/process/stop-launched.ts';
import { loadJsonConfig } from './load-json-config';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const rootDir = join(__dirname, '..');
const logsDir = join(rootDir, 'logs');

const { values: flags } = parseArgs({
	args: process.argv.slice(2),
	options: { quick: { default: false, type: 'boolean' } },
	strict: true,
});

// Ensure logs directory exists
if (!existsSync(logsDir)) {
	mkdirSync(logsDir, { recursive: true });
}

// Populate environment from JSON config for child processes
const { config, configPath } = loadJsonConfig(rootDir);
const configuredSecrets = collectConfiguredSecrets(rootDir, config);

// ANSI color codes
const colors: Record<string, string> = {
	blue: '\x1b[34m',
	bright: '\x1b[1m',
	cyan: '\x1b[36m',
	dim: '\x1b[2m',
	green: '\x1b[32m',
	magenta: '\x1b[35m',
	red: '\x1b[31m',
	reset: '\x1b[0m',
	yellow: '\x1b[33m',
};

/** Rotation notices keep the launcher's console colours. */
const rotationReport: RotationReport = {
	error: (message) => console.error(`${colors['red']}${message}${colors['reset']}`),
	info: (message) => console.log(`${colors['dim']}${message}${colors['reset']}`),
};

/**
 * Strip ANSI escape sequences from text
 */
function stripAnsi(text: string): string {
	// eslint-disable-next-line no-control-regex -- ANSI escape sequences require control characters
	return text.replace(/\x1b\[[0-9;]*[a-zA-Z]/g, '');
}

/**
 * Format timestamp for console output
 */
function getTimestamp(): string {
	return new Date().toLocaleTimeString('en-US', { hour12: false });
}

/**
 * Log to console with color and prefix
 */
function log(prefix: string, message: string, color = colors['reset'] ?? ''): void {
	const lines = message
		.toString()
		.split('\n')
		.filter((line) => line.trim());
	lines.forEach((line) => {
		console.log(
			`${colors['dim']}[${getTimestamp()}]${colors['reset']} ${color}[${prefix}]${colors['reset']} ${line}`,
		);
	});
}

/**
 * Process log lines and add timestamps where needed
 */
function processLogLines(cleanMessage: string): string {
	const lines = cleanMessage.split('\n');
	const processedLines = lines.map((line) => {
		// Skip empty lines
		if (!line.trim()) {
			return line;
		}

		// Check if line already has a timestamp
		// Backend logger (Winston) format: 2025-11-14T15:21:34.123Z [LEVEL]:
		// Morgan format: 127.0.0.1 - - [06/Nov/2025:14:53:21 +0000]
		const hasWinstonTimestamp = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}/.test(line.trim());
		const hasMorganTimestamp = /^\d+\.\d+\.\d+\.\d+ - - \[/.test(line.trim());

		if (hasWinstonTimestamp || hasMorganTimestamp) {
			// Already has timestamp, keep as-is
			return line;
		} else {
			// Add ISO 8601 timestamp for consistency
			const ts = new Date().toISOString();
			return `${ts} ${line}`;
		}
	});

	return processedLines.join('\n');
}

interface DevServer {
	/** Resolves when the process has ended and all it printed is out. */
	closed: Promise<unknown>;
	proc: ChildProcess;
	/** Missing when the process could not be started at all. */
	service?: LaunchedService;
}

/**
 * Start a server process with log redirection
 */
function startServer(name: string, command: string, args: string[], color: string): DevServer {
	log(name, `Starting ${name} server...`, color);

	// Create rotating log streams
	const openLog = (file: string) =>
		flags.quick ? null : new RotatingLog(logsDir, file, rotationReport);
	const logStream = openLog(`${name}.log`);
	const errorStream = openLog(`${name}.error.log`);
	const stdoutScrubber = new SecretScrubber(configuredSecrets);
	const stderrScrubber = new SecretScrubber(configuredSecrets);

	// Spawn the process
	// Note: shell: false is more secure when passing args as array
	const proc = spawn(command, args, {
		cwd: rootDir,
		// Spawns the app's own dev servers, which read the developer's whole environment (config
		// overrides, proxy settings, editor integration) by design.
		env: { ...process.env, FORCE_COLOR: '1' }, // allow-env-spread-policy
		shell: false, // Enable colors in output
	});
	// Register the server for stop.ts the way start.ts does. It ends nothing that isn't recorded.
	const service =
		proc.pid === undefined
			? undefined
			: { name, pid: proc.pid, start: writePidFile(logsDir, name, proc.pid) };

	/** Show what a server printed, and copy it to its log without the colors. */
	const showOutput = (message: string): void => {
		log(name, message, color);
		logStream?.write(processLogLines(stripAnsi(message)));
	};
	const showError = (message: string): void => {
		log(name, message, colors['red']);
		errorStream?.write(processLogLines(stripAnsi(message)));
	};
	proc.stdout?.on('data', (data: Buffer) => showOutput(stdoutScrubber.push(data)));
	proc.stderr?.on('data', (data: Buffer) => showError(stderrScrubber.push(data)));

	// Handle process exit
	proc.on('close', (code: null | number) => {
		showOutput(stdoutScrubber.finish());
		showError(stderrScrubber.finish());
		const exitColor = code === 0 ? colors['green'] : colors['red'];
		log(name, `Process exited with code ${code}`, exitColor ?? '');
		// A server can outlive the process launched for it. stop.ts still needs its record then.
		if (recordedProcesses(logsDir, name).length === 0) removePidFile(logsDir, name);
		logStream?.end();
		errorStream?.end();
	});

	// Handle process errors
	proc.on('error', (error: Error) => {
		log(name, `Process error: ${error.message}`, colors['red'] ?? '');
		// Add timestamp for process errors since they don't come from Winston
		errorStream?.write(
			`[${new Date().toISOString()}] ERROR: ${redactText(error.message, configuredSecrets)}\n`,
		);
		if (!service) endServers();
	});

	const closed = new Promise((resolve) => proc.on('close', resolve));
	return service ? { closed, proc, service } : { closed, proc };
}

// Start servers
console.log(
	`${colors['bright']}${colors['cyan']}🚀 Starting Development Servers${colors['reset']}`,
);
console.log(
	`${colors['dim']}${flags.quick ? 'No log files' : `Logs directory: ${logsDir}`}${colors['reset']}\n`,
);

const backend = startServer(
	'backend',
	'bun',
	['run', '--cwd', 'backend', 'dev'],
	colors['blue'] ?? '',
);
const frontend = startServer(
	'frontend',
	'bun',
	['run', '--cwd', 'frontend', 'dev'],
	colors['magenta'] ?? '',
);

// Handle graceful shutdown
const shutdown = (signal: string): void => {
	console.log(
		`\n${colors['yellow']}Received ${signal}, shutting down gracefully...${colors['reset']}`,
	);

	backend.proc.kill('SIGTERM');
	frontend.proc.kill('SIGTERM');

	// Force kill after 5 seconds if processes don't exit
	setTimeout(() => {
		console.log(`${colors['red']}Force killing processes...${colors['reset']}`);
		endServers();
	}, 5000);
};

/** End both servers and what they started, and leave with a failure. */
function endServers(): never {
	for (const { service } of [frontend, backend]) if (service) stopLaunched(logsDir, service);
	process.exit(1);
}

/**
 * Record the process that listens for a server, once it does. A server that isn't up yet may take
 * as long as it needs, because its code may be waiting for a fix. The launch fails when its process
 * ends before that, or when anything else answers: the browser would talk to the wrong program.
 */
async function watchStart({ closed, service }: DevServer, port: number): Promise<void> {
	if (!service) return;
	const { name } = service;
	for (;;) {
		const result = await waitForService(service, { label: name, logsDir, port });
		if (result === 'listening') return;
		// What it printed last says why. A program it left behind can keep its output open.
		if (result === 'exited') await Promise.race([closed, Bun.sleep(2_000)]);
		if (result !== 'timeout' && !(await isPortFree(port, 3_000))) break;
		if (result === 'exited') {
			log(name, `Ended before it listened on port ${String(port)}`, colors['red']);
			endServers();
		}
		log(name, `Still not listening on port ${String(port)}`, colors['yellow']);
	}
	log(name, `Port ${String(port)} answers, but not confirmed as this ${name}`, colors['red']);
	const setting = `server.${name}Port in ${configPath}`;
	console.error(describePortHolder({ launchedPid: service.pid, port, setting }));
	endServers();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

// Handle uncaught exceptions
process.on('uncaughtException', (error: Error) => {
	console.error(`${colors['red']}Uncaught exception: ${error.message}${colors['reset']}`);
	console.error(error.stack);
	shutdown('uncaughtException');
});

// Handle unhandled promise rejections
process.on('unhandledRejection', (reason: unknown, promise: Promise<unknown>) => {
	console.error(`${colors['red']}Unhandled rejection at:${colors['reset']}`, promise);
	console.error(`${colors['red']}Reason:${colors['reset']}`, reason);
});

const { backendPort = 3331, frontendPort = 3330 } = config.server ?? {};
void watchStart(backend, backendPort);
void watchStart(frontend, frontendPort);

// Keep the process alive
process.stdin.resume();
