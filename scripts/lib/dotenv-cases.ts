/**
 * No `.env` file changes a command or a build. Bun and Vite each read such files by themselves and
 * each has its own switch: `env = false` in bunfig.toml, which only counts above the first table, and
 * `envDir: false` in frontend/vite.config.ts. Each case has a control that shows the planted file or
 * variable would be seen.
 */
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { loadFromFrontend } from './frontend-render.ts';

type Assert = (condition: boolean, message: string) => void;
interface Vite {
	resolveConfig: (
		inline: object,
		command: 'build',
		mode: string,
		nodeEnv: string,
	) => Promise<{ env: Record<string, unknown> }>;
}

const repoRoot = resolve(import.meta.dir, '../..');
const PLANTED = 'planted-by-the-dotenv-check';

/** Run a package script beside a planted `.env`, and return what it sees. */
function seenByScript(dir: string, inherited: Record<string, string>): string {
	const { DOTENV_CHECK: _dropped, ...env } = process.env;
	const run = spawnSync(process.execPath, ['run', '--silent', 'show'], {
		cwd: dir,
		encoding: 'utf8',
		env: { ...env, ...inherited },
	});
	if (run.status !== 0) throw new Error(`the probe script failed: ${run.stderr}`);
	return run.stdout.trim();
}

/** Bun, through the repository's own bunfig.toml. */
function bunReadsNoDotenv(dir: string, assert: Assert): void {
	writeFileSync(join(dir, '.env'), `DOTENV_CHECK=${PLANTED}\n`);
	writeFileSync(join(dir, 'show.ts'), "console.log(process.env.DOTENV_CHECK ?? 'nothing');\n");
	writeFileSync(join(dir, 'package.json'), '{ "scripts": { "show": "bun show.ts" } }\n');
	const without = seenByScript(dir, {});
	assert(without === PLANTED, `control: without bunfig.toml Bun reads .env, got ${without}`);

	copyFileSync(join(repoRoot, 'bunfig.toml'), join(dir, 'bunfig.toml'));
	const withFile = seenByScript(dir, {});
	assert(withFile === 'nothing', `bunfig.toml must stop Bun reading .env, got ${withFile}`);
	const inherited = seenByScript(dir, { DOTENV_CHECK: 'inherited' });
	assert(inherited === 'inherited', `an inherited variable must still arrive, got ${inherited}`);
}

/** Vite, through the real frontend config on another root. */
async function viteReadsNoDotenv(dir: string, assert: Assert): Promise<void> {
	writeFileSync(
		join(dir, '.env.production'),
		`NODE_ENV=development\nVITE_DOTENV_CHECK=${PLANTED}\n`,
	);
	const { resolveConfig } = await loadFromFrontend<Vite>('vite');
	const prior = process.env['NODE_ENV'];
	const buildEnv = async (inline: object): Promise<Record<string, unknown>> => {
		// Vite keeps what an earlier resolve read from a file in these two.
		delete process.env['NODE_ENV'];
		delete process.env['VITE_USER_NODE_ENV'];
		const config = await resolveConfig(
			{ logLevel: 'silent', root: dir, ...inline },
			'build',
			'production',
			'production',
		);
		return config.env;
	};
	try {
		const control = await buildEnv({ configFile: false });
		assert(
			control['DEV'] === true && control['VITE_DOTENV_CHECK'] === PLANTED,
			'control: by default Vite takes NODE_ENV and VITE_* from .env.production',
		);
		const env = await buildEnv({ configFile: join(repoRoot, 'frontend/vite.config.ts') });
		assert(
			env['PROD'] === true && env['DEV'] === false,
			'the build must stay a production build',
		);
		assert(!('VITE_DOTENV_CHECK' in env), 'no VITE_* value from a file may reach the bundle');
	} finally {
		delete process.env['VITE_USER_NODE_ENV'];
		if (prior === undefined) delete process.env['NODE_ENV'];
		else process.env['NODE_ENV'] = prior;
	}
}

/** Run both checks in a directory of their own. */
async function checkDotenvIsIgnored(assert: Assert): Promise<void> {
	const dir = mkdtempSync(join(tmpdir(), 'dotenv-check-'));
	try {
		bunReadsNoDotenv(dir, assert);
		await viteReadsNoDotenv(dir, assert);
	} finally {
		rmSync(dir, { force: true, recursive: true });
	}
}

export { checkDotenvIsIgnored };
