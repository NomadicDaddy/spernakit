/** The dev and preview servers use this checkout's own ports, and only those. */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { backendProxyAuthority } from '../../frontend/vite-plugins/proxyTarget.ts';
import { readServerSettings } from '../../frontend/vite-plugins/serverSettings.ts';
import { loadFromFrontend } from './frontend-render.ts';

type Assert = (condition: boolean, message: string) => void;
interface ServerOptions {
	port?: number;
	proxy?: Record<string, { target?: string }>;
	strictPort?: boolean;
}
interface Vite {
	resolveConfig: (
		inline: object,
		command: 'serve',
	) => Promise<{ define?: object; preview: ServerOptions; server: ServerOptions }>;
}

const repoRoot = resolve(import.meta.dir, '../..');
const DEFAULTS = { backendPort: 3331, frontendPort: 3330, host: '127.0.0.1' };

function checkLayers(assert: Assert): void {
	const root = mkdtempSync(join(tmpdir(), 'vite-server-'));
	const read = (): string => JSON.stringify(readServerSettings(root, 'app', DEFAULTS));
	try {
		assert(read() === JSON.stringify(DEFAULTS), `no config file: the defaults, got ${read()}`);
		mkdirSync(join(root, 'config'));
		const path = join(root, 'config', 'app.json');
		writeFileSync(path, '{ "server": { "backendPort": 3471, "frontendPort": 3470 } }');
		assert(
			read() === '{"backendPort":3471,"frontendPort":3470,"host":"127.0.0.1"}',
			`the app's ports go over the defaults, got ${read()}`,
		);
		writeFileSync(path, '{ "security": { "cookieSecret": "planted-secret" ');
		let message = '';
		try {
			read();
		} catch (err) {
			message = err instanceof Error ? err.message : String(err);
		}
		assert(
			message.includes('app.json') && !message.includes('planted'),
			`a broken config is named and not quoted, got ${message}`,
		);
	} finally {
		rmSync(root, { force: true, recursive: true });
	}
}

/** The real vite.config.ts, against the settings of the checkout it is in. */
async function checkRealConfig(assert: Assert): Promise<void> {
	const { app, server } = JSON.parse(
		readFileSync(join(repoRoot, 'backend/src/config/defaults.json'), 'utf8'),
	) as { app: { slug: string }; server: typeof DEFAULTS };
	const { backendPort, frontendPort, host } = {
		...server,
		...readServerSettings(repoRoot, app.slug, server),
	};
	const { resolveConfig } = await loadFromFrontend<Vite>('vite');
	const config = await resolveConfig(
		{ configFile: join(repoRoot, 'frontend/vite.config.ts'), logLevel: 'silent' },
		'serve',
	);
	const target = `http://${backendProxyAuthority(host, backendPort)}`;
	for (const [name, options] of Object.entries({
		dev: config.server,
		preview: config.preview,
	})) {
		assert(options.port === frontendPort, `${name}: the port is ${String(options.port)}`);
		assert(options.strictPort === true, `${name}: a taken port must stop the start`);
		const actual = options.proxy?.['/api']?.target;
		assert(actual === target, `${name}: /api goes to ${String(actual)}, not ${target}`);
	}
	assert(
		JSON.stringify(config.define).includes(`"__BACKEND_PORT__":"${String(backendPort)}"`),
		'the build knows the same backend port',
	);
}

/** Run both checks. */
async function checkViteServer(assert: Assert): Promise<void> {
	checkLayers(assert);
	await checkRealConfig(assert);
}

export { checkViteServer };
