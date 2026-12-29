#!/usr/bin/env bun
/**
 * Regression test: planning a template sync only reads the app.
 *
 * It runs the real planner from a throwaway template against a throwaway app, first without a live
 * config, as in a fresh worktree, then with one. The planner used to create a missing config with
 * new keys, and to change who may read an existing one. The app's own branding has to be found both
 * ways, or every branded file would count as drifted.
 */
import {
	chmodSync,
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { exit } from 'node:process';

import { scrubbedEnv } from './lib/regression/scrubbed-env.ts';

/** The planner reads the template from the checkout it runs in, so that one is a small copy. */
const COPIED = [
	'backend/src/config',
	'scripts/lib',
	'scripts/load-json-config.ts',
	'scripts/smokestack/check-script-targets.ts',
	'scripts/template-shared.ts',
	'scripts/template-sync-plan.ts',
];
const MISSING = 'frontend/src/added.ts';

const repoRoot = join(import.meta.dir, '..');
const root = mkdtempSync(join(tmpdir(), 'spernakit-sync-plan-'));
const template = join(root, 'template');
const app = join(root, 'app');
const packet = join(root, 'packet');
const failures: string[] = [];
let checks = 0;

function assert(condition: boolean, message: string): void {
	checks++;
	if (!condition) failures.push(message);
}

function run(command: string[], cwd: string): string {
	const result = Bun.spawnSync(command, {
		cwd,
		env: scrubbedEnv(),
		stderr: 'pipe',
		stdout: 'pipe',
		windowsHide: true,
	});
	const output = `${result.stdout.toString()}${result.stderr.toString()}`;
	if (result.exitCode !== 0) throw new Error(`${command.join(' ')} failed: ${output}`);
	return output;
}

function write(folder: string, file: string, content: unknown): void {
	mkdirSync(dirname(join(folder, file)), { recursive: true });
	const text = typeof content === 'string' ? content : `${JSON.stringify(content, null, '\t')}\n`;
	writeFileSync(join(folder, file), text);
}

const configOf = (name: string, slug: string, backendPort: number) => ({
	app: { description: `${name} described`, name, slug },
	server: { backendPort, frontendPort: backendPort - 1 },
});

function writeTemplate(): void {
	for (const file of COPIED)
		cpSync(join(repoRoot, file), join(template, file), { dereference: true, recursive: true });
	// The real one needs an installed package, and nothing here depends on what it writes.
	write(template, 'backend/src/config/configLogger.ts', 'export const configLogger = console;\n');
	write(template, 'package.json', { name: 'spernakit', version: '9.0.0' });
	write(template, 'README.md', '# Spernakit v3\n');
	write(template, 'config/example.json', configOf('Spernakit v3', 'spernakit', 3331));
	write(template, MISSING, 'export {};\n');
	write(template, 'scripts/template-manifest.json', {
		$comment: 'Fixture',
		branded: ['README.md', 'config/example.json'],
	});
	const git = ['git', '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'core.autocrlf=false'];
	run([...git, 'init', '-b', 'main'], template);
	run(
		[...git, 'add', 'README.md', 'config', MISSING, 'scripts/template-manifest.json'],
		template,
	);
	run([...git, 'commit', '-m', 'v9.0.0'], template);
	run([...git, 'tag', 'v9.0.0'], template);
}

/** Every file and folder of the app with its content and who may read it. */
function snapshot(): Record<string, string> {
	const paths = ['', ...(readdirSync(app, { recursive: true }) as string[])].sort();
	return Object.fromEntries(
		paths.map((path) => {
			const full = join(app, path);
			const info = statSync(full);
			const content = info.isFile() ? readFileSync(full).toString('base64') : 'folder';
			const access =
				process.platform === 'win32' ? run(['icacls', full], app) : info.mode.toString(8);
			return [path, `${content} ${access}`];
		}),
	);
}

/** Plan a sync and give back the branded files it lists. The app must be the same afterward. */
function plan(label: string): string {
	const before = snapshot();
	const versions = ['--from', '9.0.0', '--to', '9.0.0'];
	const script = join(template, 'scripts/template-sync-plan.ts');
	run(['bun', script, '--app', app, ...versions, '--out', packet], template);
	const after = snapshot();
	for (const path of new Set([...Object.keys(before), ...Object.keys(after)]))
		assert(before[path] === after[path], `${label}: ${path || 'the app folder'} was changed`);
	assert(existsSync(join(packet, 'summary.md')), `${label}: the packet must be written`);
	assert(
		readFileSync(join(packet, 'pure-copy.txt'), 'utf8').includes(`${MISSING} (missing-in-app)`),
		`${label}: control: the packet must list a missing file`,
	);
	return readFileSync(join(packet, 'branded-copy.txt'), 'utf8');
}

try {
	writeTemplate();
	const own = configOf('Fixture App', 'fixture-app', 4001);
	write(app, 'package.json', { name: 'fixture-app', spernakit_version: '9.0.0' });
	write(app, 'backend/src/config/defaults.json', own);
	write(app, 'README.md', '# Fixture App\n');
	write(app, 'config/example.json', own);
	const withoutConfig = plan('without a config');
	assert(withoutConfig === '', `the defaults must give the branding: ${withoutConfig}`);

	write(app, 'config/fixture-app.json', configOf('Renamed App', 'fixture-app', 5001));
	chmodSync(join(app, 'config'), 0o755);
	chmodSync(join(app, 'config/fixture-app.json'), 0o644);
	const stale = plan('with a config that says something else');
	assert(
		stale.includes('README.md (drifted)') && stale.includes('config/example.json (drifted)'),
		`the live config must win over the defaults: ${stale}`,
	);
	write(app, 'README.md', '# Renamed App\n');
	write(app, 'config/example.json', configOf('Renamed App', 'fixture-app', 5001));
	const withConfig = plan('with a config');
	assert(withConfig === '', `the live config must give the branding: ${withConfig}`);
} finally {
	rmSync(root, { force: true, maxRetries: 10, recursive: true, retryDelay: 200 });
}
if (failures.length > 0) {
	console.error(`[FAIL] template sync plan config:\n - ${failures.join('\n - ')}`);
	exit(1);
}
console.log(`Template sync plan config checks passed (${String(checks)} assertions).`);
