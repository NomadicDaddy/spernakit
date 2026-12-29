/** A small checkout with the real launchers and two servers of a few lines, for launcher-checks.ts. */
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { killProcess } from './kill.ts';

const COPIED = [
	'backend/src/config',
	'backend/src/db/migrate/lock.ts',
	'scripts/dev-with-logs.ts',
	'scripts/lib/app-config-types.ts',
	'scripts/lib/crypto-keys.ts',
	'scripts/lib/process',
	'scripts/load-json-config.ts',
	'scripts/start.ts',
	'scripts/stop.ts',
];
const ENV_KEYS = [
	'APPDATA',
	'HOME',
	'LOCALAPPDATA',
	'PATH',
	'PATHEXT',
	'Path',
	'PROGRAMDATA',
	'SYSTEMROOT',
	'TEMP',
	'TMP',
	'USERNAME',
	'USERPROFILE',
	'WINDIR',
];
/** Far more than any launcher needs. One that hangs must not hang the test. */
const RUN_MS = 90_000;
/** Stands in the config, so the launchers have to keep it out of what they print. */
export const MADE_UP_KEY = 'made-up-key-'.repeat(6);
export const SERVICES = ['backend', 'frontend'] as const;
type Service = (typeof SERVICES)[number];
export type Ports = Record<Service, number>;

/**
 * A server that answers with its own process number. It notes a polite stop in `<service>.asked`,
 * and can be told to ignore it, or to fail at its start with a short message that holds a secret.
 * With `ending`, that message has no line end, and the process ends.
 */
function serverSource(service: Service): string {
	return `import { existsSync, readFileSync, writeFileSync } from 'node:fs';
const root = import.meta.dirname.split(/[\\\\/]${service}/)[0];
process.on('SIGTERM', () => {
	if (existsSync(root + '/stubborn')) return;
	writeFileSync(root + '/${service}.asked', '');
	process.exit(0);
});
const { security, server } = JSON.parse(readFileSync(root + '/config/app.json', 'utf8'));
if (existsSync(root + '/broken-${service}')) {
	const reason = 'No ${service} today: ' + security.encryptionKey;
	if (existsSync(root + '/ending')) {
		process.stderr.write(reason);
		process.exit(3);
	}
	throw new Error(reason);
}
Bun.serve({ fetch: () => new Response(String(process.pid)), hostname: '127.0.0.1', port: server.${service}Port });
`;
}

function scriptsOf(repoRoot: string, workspace = ''): Record<string, string> {
	const file = path.join(repoRoot, workspace, 'package.json');
	return (JSON.parse(readFileSync(file, 'utf8')) as { scripts: Record<string, string> }).scripts;
}

function childEnv(): Record<string, string> {
	return Object.fromEntries(
		ENV_KEYS.flatMap((key) => {
			const value = process.env[key];
			return value === undefined ? [] : [[key, value]];
		}),
	);
}

export class Checkout {
	readonly root: string;
	readonly #ports: Ports;

	constructor(folder: string, repoRoot: string, ports: Ports) {
		this.root = folder;
		this.#ports = ports;
		for (const file of COPIED)
			cpSync(path.join(repoRoot, file), path.join(folder, file), {
				dereference: true,
				recursive: true,
			});
		// Its app name would lead the launchers to another config file than the one below.
		rmSync(path.join(folder, 'backend/src/config/defaults.json'), { force: true });
		const { dev: devLauncher, 'dev:quick': quick, start, stop } = scriptsOf(repoRoot);
		const write = (file: string, content: unknown): void => {
			mkdirSync(path.dirname(path.join(folder, file)), { recursive: true });
			const text = typeof content === 'string' ? content : JSON.stringify(content);
			writeFileSync(path.join(folder, file), text);
		};
		write('package.json', {
			scripts: {
				'check-application': 'bun -e 0',
				dev: devLauncher,
				'dev:backend': 'bun run --cwd backend dev',
				'dev:frontend': 'bun run --cwd frontend dev',
				'dev:quick': quick,
				start,
				stop,
			},
			type: 'module',
		});
		write('config/app.json', {
			security: { encryptionKey: MADE_UP_KEY },
			server: { backendPort: ports.backend, frontendPort: ports.frontend },
		});
		// The real one needs an installed package, and nothing here depends on what it writes.
		write('backend/src/config/configLogger.ts', 'export const configLogger = console;\n');
		write('backend/package.json', { scripts: { dev: scriptsOf(repoRoot, 'backend')['dev'] } });
		write('backend/src/app.ts', serverSource('backend'));
		// The second command keeps a shell between `bun run` and the server. It passes no signal on.
		const dev = process.platform === 'win32' ? 'bun server.ts' : 'bun server.ts; exit $?';
		write('frontend/package.json', { scripts: { dev } });
		write('frontend/server.ts', serverSource('frontend'));
	}

	file(name: string): string {
		return path.join(this.root, 'logs', name);
	}

	/** What a file in logs/ holds, or nothing when it isn't there. */
	read(name: string): string {
		return existsSync(this.file(name)) ? readFileSync(this.file(name), 'utf8') : '';
	}

	/** The process number that a server gives, or null when none answers. */
	async answer(service: Service): Promise<null | number> {
		try {
			const url = `http://127.0.0.1:${String(this.#ports[service])}/`;
			return Number(await (await fetch(url, { signal: AbortSignal.timeout(2_000) })).text());
		} catch {
			return null;
		}
	}

	launch(script: string): Bun.Subprocess<'pipe', 'pipe', 'pipe'> {
		return Bun.spawn(['bun', 'run', script], {
			cwd: this.root,
			env: childEnv(),
			stderr: 'pipe',
			stdin: 'pipe',
			stdout: 'pipe',
			windowsHide: true,
		});
	}

	async run(script: string): Promise<{ code: number; output: string }> {
		const child = this.launch(script);
		const limit = setTimeout(() => killProcess(child.pid, `${script}, which hangs`), RUN_MS);
		const [out, err, code] = await Promise.all([
			new Response(child.stdout).text(),
			new Response(child.stderr).text(),
			child.exited,
		]);
		clearTimeout(limit);
		return { code, output: out + err };
	}

	/** End whatever a failed case left, by the numbers that the servers give themselves. */
	async cleanUp(): Promise<void> {
		for (const service of SERVICES) {
			const pid = await this.answer(service);
			if (pid !== null && pid !== process.pid) killProcess(pid, 'left by a check');
		}
		rmSync(this.root, { force: true, maxRetries: 10, recursive: true, retryDelay: 200 });
	}
}
