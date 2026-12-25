#!/usr/bin/env bun
/**
 * Bootstrap a self-contained, locally-hosted production deployment.
 *
 * Distinct from smoke (test) and staging — pre-authors the config (with crypto
 * secrets) so the container's first-boot bootstrap path is skipped entirely.
 * Production deploys provision config explicitly, not by synthesizing it from
 * defaults inside the container.
 *
 * Usage:
 *   bun scripts/deploy-local-prod.ts [options]
 *
 * The generated config always sets security.cookieSecure=true, which the production validator
 * requires. A plain-HTTP URL on a non-loopback host can never carry those cookies, so it is refused
 * before anything is written; HTTPS and loopback HTTP (localhost, 127.0.0.0/8, [::1]) are accepted.
 * Chromium and Firefox accept Secure cookies over loopback HTTP; WebKit (Safari) has not always,
 * so use an HTTPS frontend URL when Safari must sign in.
 *
 * Options:
 *   --frontend-url <url>     Browser-facing URL, HTTPS or loopback HTTP
 *                            (default: http://localhost:<frontend-port>)
 *   --allowed-origins <csv>  Comma-separated CORS origins (default: <frontend-url>)
 *   --frontend-port <n>      Host port for nginx (default: 3330)
 *   --backend-port <n>       Internal backend port (default: server.backendPort of the config that is
 *                            kept, or of defaults.json; one that differs from a kept config is refused)
 *   --image <reference>      Local image reference (default: <slug>-test:<version>)
 *   --appdata-root <path>    Host path for persistent data (falls back to $APPDATA_ROOT, then
 *                            %ProgramData%\appdata\production on Windows, /opt/appdata elsewhere)
 *   --backups-root <path>    Host path for backups (falls back to $BACKUPS_ROOT, then
 *                            %ProgramData%\backups\production on Windows, /opt/backups elsewhere)
 *   --rotate-secrets         Regenerate secrets even if config exists (DESTRUCTIVE)
 *   --skip-image-check       Don't verify the image exists in the local Docker daemon
 *   --up                     Run `docker compose --env-file compose.vars up -d` after scaffolding
 */
import { spawnSync } from 'node:child_process';
import {
	chmodSync,
	copyFileSync,
	existsSync,
	mkdirSync,
	readFileSync,
	writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { generateEcKeyPair, generateHexKey, generateSecureKey } from './lib/crypto-keys.ts';
import { isPort, type KeptConfig, settleBackendPort } from './lib/local-prod-backend-port.ts';
import { frontendUrlRefusal } from './lib/local-prod-frontend-url.ts';

const __dirname = dirname(fileURLToPath(import.meta.url));
const projectRoot = join(__dirname, '..');

interface DefaultsJson {
	[section: string]: unknown;
	app: { slug: string };
	cors: Record<string, unknown>;
	security: Record<string, unknown>;
	server: Record<string, unknown>;
}

interface PackageJson {
	version: string;
}

const defaults = JSON.parse(
	readFileSync(join(projectRoot, 'backend/src/config/defaults.json'), 'utf8'),
) as DefaultsJson;
const pkg = JSON.parse(readFileSync(join(projectRoot, 'package.json'), 'utf8')) as PackageJson;

const APP_SLUG = defaults.app.slug;
const APP_VERSION = pkg.version;

const { values } = parseArgs({
	options: {
		'allowed-origins': { type: 'string' },
		'appdata-root': { type: 'string' },
		'backend-port': { type: 'string' },
		'backups-root': { type: 'string' },
		'frontend-port': { default: '3330', type: 'string' },
		'frontend-url': { type: 'string' },
		image: { type: 'string' },
		'rotate-secrets': { default: false, type: 'boolean' },
		'skip-image-check': { default: false, type: 'boolean' },
		up: { default: false, type: 'boolean' },
	},
});

const frontendPort = Number(values['frontend-port']);
if (!isPort(frontendPort)) {
	console.error('❌ --frontend-port must be a whole number from 1 to 65535');
	process.exit(1);
}

const frontendUrl = values['frontend-url'] ?? `http://localhost:${frontendPort}`;
const allowedOrigins = (values['allowed-origins'] ?? frontendUrl)
	.split(',')
	.map((s) => s.trim())
	.filter(Boolean);

const urlRefusal = frontendUrlRefusal(frontendUrl);
if (urlRefusal !== null) {
	console.error(`❌ ${urlRefusal}`);
	process.exit(1);
}

// Windows defaults derive from %ProgramData% rather than a drive letter: a hardcoded D: is this
// machine's layout, not a convention, and an adopter with only C: got a surprising deploy root.
// The APPDATA_ROOT / BACKUPS_ROOT env vars are the documented knob (see DEPLOYMENT.md and
// docker-compose.production.yml), so honour them before falling back to a platform default.
const isWindows = process.platform === 'win32';
const programData = process.env.ProgramData ?? 'C:/ProgramData';
const appdataRoot =
	values['appdata-root'] ??
	process.env.APPDATA_ROOT ??
	(isWindows ? join(programData, 'appdata/production') : '/opt/appdata');
const backupsRoot =
	values['backups-root'] ??
	process.env.BACKUPS_ROOT ??
	(isWindows ? join(programData, 'backups/production') : '/opt/backups');
const image = values.image ?? `${APP_SLUG}-test:${APP_VERSION}`;

const deployDir = join(appdataRoot, APP_SLUG);
const configDir = join(deployDir, 'config');
const configPath = join(configDir, `${APP_SLUG}.json`);
const dataDir = join(deployDir, 'data');
const logsDir = join(deployDir, 'logs');
const backupsDir = join(backupsRoot, APP_SLUG);
const composeSrc = join(projectRoot, 'docker-compose.production.yml');
const composeDest = join(deployDir, 'docker-compose.yml');
const composeVarsPath = join(deployDir, 'compose.vars');

if (!existsSync(composeSrc)) {
	console.error(`❌ docker-compose.production.yml not found at ${composeSrc}`);
	process.exit(1);
}

const isConfigKept = existsSync(configPath) && !values['rotate-secrets'];
let keptConfig: KeptConfig | null = null;
if (isConfigKept) {
	try {
		keptConfig = JSON.parse(readFileSync(configPath, 'utf8')) as KeptConfig | null;
	} catch {
		// Reported below, where the other findings about a kept config are.
	}
}
const backendPort = settleBackendPort({
	configPath,
	defaultPort: defaults.server['backendPort'],
	keptConfig,
	requested: values['backend-port'],
});
if (typeof backendPort === 'string') {
	console.error(`❌ ${backendPort}`);
	process.exit(1);
}

console.log(`Bootstrapping local-prod deploy of ${APP_SLUG}@${APP_VERSION}`);
console.log(`  appdata:   ${deployDir}`);
console.log(`  backups:   ${backupsDir}`);
console.log(`  frontend:  ${frontendUrl}`);
console.log(`  image:     ${image}`);
console.log(`  origins:   ${allowedOrigins.join(', ')}`);
console.log('  cookieSec: true');

if (!values['skip-image-check']) {
	console.log(`\nChecking local image exists: ${image}`);
	const inspect = spawnSync('docker', ['image', 'inspect', image], {
		shell: true,
		stdio: 'pipe',
	});
	if (inspect.status !== 0) {
		console.error(
			`❌ ${image} is not available in the local Docker daemon. Build it first ` +
				`(bun run docker:image:build), pull an explicitly selected downstream image, ` +
				`or pass --skip-image-check.`,
		);
		process.exit(1);
	}
	console.log('  ✓ image present');
}

mkdirSync(configDir, { recursive: true });
mkdirSync(dataDir, { recursive: true });
mkdirSync(logsDir, { recursive: true });
mkdirSync(backupsDir, { recursive: true });
console.log('\n✓ Directory tree ready');

const composeVarsContent = [
	`# Generated by scripts/deploy-local-prod.ts — edit APP_VERSION to upgrade.`,
	`APP_SLUG=${APP_SLUG}`,
	`APP_IMAGE=${image}`,
	`APP_VERSION=${APP_VERSION}`,
	`FRONTEND_PORT=${frontendPort}`,
	`BACKEND_PORT=${backendPort}`,
	`APPDATA_ROOT=${appdataRoot}`,
	`BACKUPS_ROOT=${backupsRoot}`,
	`NODE_ENV=production`,
	'',
].join('\n');
writeFileSync(composeVarsPath, composeVarsContent);
console.log(`✓ Wrote ${composeVarsPath}`);

copyFileSync(composeSrc, composeDest);
console.log(`✓ Wrote ${composeDest}`);

if (isConfigKept) {
	console.log(
		`\n✓ Config already exists at ${configPath} — leaving as-is ` +
			`(use --rotate-secrets to regenerate).`,
	);
	// An operator's config is never rewritten, but one written before secure cookies were enforced
	// carries cookieSecure=false, which the production validator rejects at startup. The fix is the
	// one-field hand edit: --rotate-secrets would also replace every key, including the encryption
	// and backup keys, which loses sessions, encrypted settings and existing backups.
	if (keptConfig === null) {
		console.warn(
			`⚠ ${configPath} is not valid JSON, so its cookie setting and port were not checked.`,
		);
	}
	if (keptConfig?.security?.cookieSecure === false) {
		console.warn(
			`⚠ ${configPath} has security.cookieSecure=false, which the production validator ` +
				`rejects, so the backend will not start. Set it to true by hand; the frontend URL ` +
				`must be HTTPS or loopback.`,
		);
	}
} else {
	if (existsSync(configPath)) {
		console.log(`\n⚠ --rotate-secrets: overwriting existing config at ${configPath}`);
	}

	const config = JSON.parse(JSON.stringify(defaults)) as DefaultsJson;
	const security = config.security as Record<string, unknown>;
	const server = config.server as Record<string, unknown>;
	const cors = config.cors as Record<string, unknown>;

	const jwt = generateEcKeyPair();
	const refresh = generateEcKeyPair();
	const mfa = generateEcKeyPair();
	security['jwtPrivateKey'] = jwt.privateKey;
	security['jwtPublicKey'] = jwt.publicKey;
	security['jwtRefreshPrivateKey'] = refresh.privateKey;
	security['jwtRefreshPublicKey'] = refresh.publicKey;
	security['mfaPrivateKey'] = mfa.privateKey;
	security['mfaPublicKey'] = mfa.publicKey;
	security['encryptionKey'] = generateHexKey(32);
	security['backupEncryptionKey'] = generateHexKey(32);
	security['cookieSecret'] = generateSecureKey(32);
	security['applicationApiKey'] = generateSecureKey(48);
	security['cookieSecure'] = true;

	server['nodeEnv'] = 'production';
	server['frontendUrl'] = frontendUrl;
	server['frontendPort'] = frontendPort;
	server['backendPort'] = backendPort;
	server['backendUrl'] = `http://localhost:${backendPort}`;
	server['trustProxy'] = true;
	// Loopback comes first: nginx in the container reaches the backend over 127.0.0.1, so without
	// it the forwarded headers are ignored and every client resolves to 127.0.0.1.
	server['trustedProxies'] = [
		'127.0.0.0/8',
		'::1/128',
		'172.16.0.0/12',
		'10.0.0.0/8',
		'192.168.0.0/16',
	];

	cors['allowedOrigins'] = allowedOrigins;
	cors['frontendDevOrigins'] = [];
	cors['inheritFrontendUrl'] = false;

	writeFileSync(configPath, JSON.stringify(config, null, '\t'), 'utf8');
	try {
		chmodSync(configPath, 0o400);
	} catch {
		// chmod is a no-op on Windows bind mounts; container entrypoint re-applies on first read.
	}
	console.log(`✓ Wrote ${configPath} (production-authored, secrets generated)`);
}

console.log('\nNext steps:');
console.log(`  cd ${deployDir}`);
console.log(`  docker compose --env-file compose.vars up -d`);
console.log(`  docker compose --env-file compose.vars logs -f`);
console.log(`\nApp will be reachable at ${frontendUrl}`);

if (values.up) {
	console.log('\n--up: starting the selected image now...');
	const up = spawnSync('docker', ['compose', '--env-file', 'compose.vars', 'up', '-d'], {
		cwd: deployDir,
		shell: true,
		stdio: 'inherit',
	});
	if (up.status !== 0) process.exit(up.status ?? 1);
	console.log('\n✓ Container started. Tail logs with:');
	console.log(`  docker compose --env-file ${composeVarsPath} -f ${composeDest} logs -f`);
}
