#!/usr/bin/env bun
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { loadJsonConfig } from '../../load-json-config.ts';
import { createRotatingStream } from './dev-log-rotation.ts';
import { collectConfiguredSecrets, SecretScrubber } from './secret-scrubber.ts';

const scrubbedChildPath = fileURLToPath(import.meta.url);

/**
 * Run a server and write what it prints to its two logs, without the secrets.
 * @param argv - Repo root, logs directory, name, working directory, command and its arguments
 * @param maxLogSize - The size at which a log is moved aside, for the test
 */
function runScrubbedChild(argv = process.argv.slice(2), maxLogSize?: string): void {
	const [repoRoot, logsDir, name, cwd, command, ...args] = argv;
	if (!repoRoot || !logsDir || !name || !cwd || !command) {
		console.error('scrubbed-child requires repo root, logs directory, name, cwd, and command');
		process.exit(2);
	}

	const { config } = loadJsonConfig(repoRoot);
	const secrets = collectConfiguredSecrets(repoRoot, config);
	const stdout = createRotatingStream(logsDir, `${name}.log`, console, maxLogSize);
	const stderr = createRotatingStream(logsDir, `${name}.error.log`, console, maxLogSize);
	const stdoutScrubber = new SecretScrubber(secrets);
	const stderrScrubber = new SecretScrubber(secrets);
	const child = spawn(command, args, {
		cwd,
		env: process.env, // allow-env-spread-policy: supervisor input is already narrowly allowlisted.
		shell: false,
		stdio: ['ignore', 'pipe', 'pipe'],
		windowsHide: true,
	});

	child.stdout?.on('data', (chunk: Buffer) => stdout.write(stdoutScrubber.push(chunk)));
	child.stderr?.on('data', (chunk: Buffer) => stderr.write(stderrScrubber.push(chunk)));

	for (const signal of ['SIGINT', 'SIGTERM'] as const) {
		process.on(signal, () => child.kill(signal));
	}

	child.on('error', (error) => stderr.write(`Child process error: ${error.message}\n`));
	child.on('close', (code) => {
		stdout.end(stdoutScrubber.finish());
		stderr.end(stderrScrubber.finish());
		// Do not call process.exit() here. The scrubbers deliberately retain a tail so secrets split
		// across chunks cannot leak, and end() may still be flushing that tail on Linux.
		// Setting the exit code lets both streams drain before the supervisor exits naturally.
		process.exitCode = code ?? 1;
	});
}

if (import.meta.main) runScrubbedChild();

export { runScrubbedChild, scrubbedChildPath };
