#!/usr/bin/env bun
/**
 * First start of a container: create `/app/config/{slug}.json` from defaults.json with fresh keys.
 * `docker/start.sh` runs this before the migrations. With a config already there, it only confirms
 * that the directory and the file are owner-only.
 *
 * Usage: bun scripts/bootstrap-config.ts [config directory]
 */
import { existsSync, mkdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

import type { AppConfig } from './lib/app-config-types.ts';
import type { SecuritySection } from './lib/key-groups.ts';

import { createSecretFile, secureSecretPath } from '../backend/src/config/secretPermissions.ts';
import { GROUP_NAMES, KEY_GROUPS } from './lib/key-groups.ts';
import { SIGN_INS_FOLDER } from './lib/local-prod-next-steps.ts';

const DEFAULTS_PATH = resolve(
	import.meta.dirname,
	'..',
	'backend',
	'src',
	'config',
	'defaults.json',
);

/**
 * Loopback comes first: nginx in this container reaches the backend over 127.0.0.1, so without it
 * the forwarded headers are ignored and every client is rate-limited and logged as 127.0.0.1.
 */
const CONTAINER_PROXIES = [
	'127.0.0.0/8',
	'::1/128',
	'172.16.0.0/12',
	'10.0.0.0/8',
	'192.168.0.0/16',
];

function buildConfig(defaults: AppConfig, isStaging: boolean): AppConfig {
	const keys: SecuritySection = {};
	for (const name of GROUP_NAMES) Object.assign(keys, KEY_GROUPS[name].generate());
	return {
		...defaults,
		cors: {
			...defaults.cors,
			...(isStaging ? { frontendDevOrigins: [], inheritFrontendUrl: true } : {}),
		},
		security: { ...defaults.security, ...keys, firstSignInsFolder: SIGN_INS_FOLDER },
		server: {
			...defaults.server,
			nodeEnv: process.env['NODE_ENV'] || 'production',
			trustedProxies: CONTAINER_PROXIES,
			trustProxy: true,
		},
	};
}

function bootstrapConfig(configDir: string): void {
	const defaults = JSON.parse(readFileSync(DEFAULTS_PATH, 'utf8')) as AppConfig;
	const slug = defaults.app?.slug;
	if (!slug) throw new Error(`${DEFAULTS_PATH} has no app.slug`);
	const configPath = join(configDir, `${slug}.json`);

	mkdirSync(configDir, { mode: 0o700, recursive: true });
	secureSecretPath(configDir, 'directory');
	// Empty means that an earlier start was killed before it wrote the keys.
	if (existsSync(configPath) && statSync(configPath).size === 0) rmSync(configPath);
	if (existsSync(configPath)) {
		secureSecretPath(configPath, 'file');
		console.log(`Config found at ${configPath}`);
		return;
	}

	console.log('No config found. Creating it from the defaults with new keys...');
	// Written by the staging deploy (scripts/lib/smoke/config-fixups.ts) on a fresh mount.
	const stagingMarker = join(configDir, '.stg-bootstrap');
	const isStaging = existsSync(stagingMarker);
	createSecretFile(configPath, JSON.stringify(buildConfig(defaults, isStaging), null, '\t'));
	if (isStaging) {
		rmSync(stagingMarker);
		console.log('Applied STG bootstrap overrides from marker');
	}
	console.log(`Config created at ${configPath}`);
}

try {
	bootstrapConfig(resolve(process.argv[2] ?? '/app/config'));
} catch (err) {
	console.error(`❌ ${err instanceof Error ? err.message : String(err)}`);
	process.exit(1);
}
