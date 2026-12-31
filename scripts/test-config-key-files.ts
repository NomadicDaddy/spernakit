#!/usr/bin/env bun
/**
 * Files that receive new keys: owner-only before the first key is written, and in the directory the
 * configuration was read from.
 *
 * Runs `createSecretFile`, the container's first-start script and `generate-keys` against temporary
 * directories. On POSIX the umask is cleared, so nothing but the code keeps the files closed.
 */
import { spawnSync } from 'node:child_process';
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import type { AppConfig } from './lib/app-config-types.ts';

import { createSecretFile } from '../backend/src/config/secretPermissions.ts';
import { GROUP_NAMES, KEY_GROUPS } from './lib/key-groups.ts';
import { isOwnerOnly } from './lib/owner-only.ts';

const ROOT = resolve(import.meta.dirname, '..');
const OLD_SECRET = 'cookie-secret-before-the-rotation';
let checks = 0;

function assert(condition: boolean, message: string): void {
	if (!condition) throw new Error(message);
	checks++;
}

function readConfig(path: string): AppConfig {
	return JSON.parse(readFileSync(path, 'utf8')) as AppConfig;
}

/** What a child needs to start and to find icacls and its temp folder, and nothing else. */
function systemEnv(): Record<string, string> {
	const names = ['PATH', 'PATHEXT', 'SystemRoot', 'TEMP', 'TMP', 'HOME', 'USERPROFILE'];
	return Object.fromEntries(
		names.flatMap((name) => {
			const value = process.env[name];
			return value === undefined ? [] : [[name, value]];
		}),
	);
}

function runScript(
	script: string,
	args: string[],
	cwd: string,
	env: Record<string, string> = {},
): string {
	const run = spawnSync(process.execPath, [join(ROOT, 'scripts', script), ...args], {
		cwd,
		encoding: 'utf8',
		env: { ...systemEnv(), ...env },
		windowsHide: true,
	});
	const output = `${run.stdout}${run.stderr}`;
	assert(run.status === 0, `${script} exits 0, got ${String(run.status)}:\n${output}`);
	return output;
}

function testCreateSecretFile(temp: string): void {
	const path = join(temp, 'created.json');
	const steps: string[] = [];
	createSecretFile(path, 'key material', {
		secure: () => {
			assert(readFileSync(path, 'utf8') === '', 'the file is still empty when it is secured');
			steps.push('secure');
		},
		write: () => steps.push('write'),
	});
	assert(steps.join() === 'secure,write', `secured before the write, got ${steps.join()}`);

	const refused = join(temp, 'refused.json');
	let message = '';
	try {
		createSecretFile(refused, 'key material', {
			secure: () => {
				throw new Error('not owner-only');
			},
			write: () => steps.push('written without protection'),
		});
	} catch (err) {
		message = err instanceof Error ? err.message : String(err);
	}
	assert(message === 'not owner-only', 'the refusal reaches the caller');
	assert(steps.length === 2, 'nothing is written to a file that cannot be secured');
	assert(!existsSync(refused), 'and no empty file is left behind');
}

function testContainerBootstrap(temp: string): void {
	const configDir = join(temp, 'container');
	mkdirSync(configDir);
	const slug = readConfig(join(ROOT, 'backend/src/config/defaults.json')).app?.slug ?? '';
	const path = join(configDir, `${slug}.json`);

	writeFileSync(join(configDir, '.stg-bootstrap'), 'marker');
	runScript('bootstrap-config.ts', [configDir], ROOT, { NODE_ENV: 'staging' });
	const created = readConfig(path);
	assert(isOwnerOnly(path), 'the created config is owner-only');
	assert(isOwnerOnly(configDir), 'its directory is owner-only');
	for (const name of GROUP_NAMES) {
		for (const field of KEY_GROUPS[name].fields) {
			const value = (created.security as Record<string, unknown>)[field];
			assert(
				typeof value === 'string' && value.length >= 32 && !/change|replace/i.test(value),
				`${field} is generated`,
			);
		}
	}
	assert(created.server?.nodeEnv === 'staging', 'NODE_ENV is taken over');
	assert(
		(created.security as Record<string, unknown>)['firstSignInsFolder'] === '/first-sign-ins',
		"the first sign-ins go into the image's volume",
	);
	assert(created.server?.trustedProxies?.[0] === '127.0.0.0/8', 'loopback is a trusted proxy');
	assert(created.cors?.inheritFrontendUrl === true, 'the staging marker is applied');
	assert(!existsSync(join(configDir, '.stg-bootstrap')), 'and removed');

	const before = readFileSync(path, 'utf8');
	runScript('bootstrap-config.ts', [configDir], ROOT);
	assert(readFileSync(path, 'utf8') === before, 'a second start keeps the config');

	writeFileSync(path, '');
	runScript('bootstrap-config.ts', [configDir], ROOT);
	assert(
		(readConfig(path).security.cookieSecret ?? '').length >= 32,
		'an empty config left by a killed start is made again',
	);
}

function testRotationFollowsConfigDir(temp: string): void {
	const usual = join(temp, 'config');
	const selected = join(temp, 'selected');
	const content = JSON.stringify({
		app: { slug: 'fixture' },
		security: { cookieSecret: OLD_SECRET },
	});
	for (const dir of [usual, selected]) {
		mkdirSync(dir);
		writeFileSync(join(dir, 'fixture.json'), content);
	}
	for (const day of ['01', '02', '03']) {
		writeFileSync(join(selected, `fixture.json.backup.2026-01-${day}T00-00-00-000Z`), day);
	}

	runScript('generate-keys.ts', ['--only', 'cookie-secret'], temp, {
		APP_SLUG: 'fixture',
		CONFIG_DIR: selected,
		NODE_ENV: 'development',
		VITE_APP_SLUG: '',
	});
	const rotated = readConfig(join(selected, 'fixture.json'));
	assert(rotated.security.cookieSecret !== OLD_SECRET, 'the selected config has a new key');
	assert(readFileSync(join(usual, 'fixture.json'), 'utf8') === content, 'the other is unchanged');
	assert(readdirSync(usual).length === 1, 'the other directory gets no backup');

	const backups = readdirSync(selected)
		.filter((name) => name.includes('.backup.'))
		.sort();
	assert(backups.length === 3, `three backups are kept, got ${String(backups.length)}`);
	assert(!backups.some((name) => name.includes('2026-01-01')), 'the oldest one is pruned');
	const newest = join(selected, backups.at(-1) ?? '');
	assert(readFileSync(newest, 'utf8') === content, 'the new backup holds the previous config');
	assert(isOwnerOnly(newest), 'the new backup is owner-only');
}

if (process.platform !== 'win32') process.umask(0);
const temp = mkdtempSync(join(tmpdir(), 'spernakit-key-files-'));
try {
	testCreateSecretFile(temp);
	testContainerBootstrap(temp);
	testRotationFollowsConfigDir(temp);
} finally {
	rmSync(temp, { force: true, recursive: true });
}
console.log(
	`[OK] key files are owner-only before keys reach them, in the config's own directory (${checks} checks)`,
);
