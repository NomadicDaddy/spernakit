#!/usr/bin/env bun
/**
 * Regression test for a new app's bootstrap gate-command mapping.
 *
 * Init withholds the smokestack runner until direct delivery, so setup temporarily rewrites
 * the template's gate commands (and qc:status) to smoke.ts before pruning absent script targets. Once
 * delivered, the app uses the runner. Both sanctioned forms normalize together for drift;
 * unrelated commands remain visible (Roger 88317845).
 *
 * It also checks that the gate builds the bundle without a second type check, and that every other
 * build still has one.
 */
import { readFileSync } from 'node:fs';
import { exit } from 'node:process';

import { applyGateScriptRewrites, GATE_SCRIPT_REWRITES } from './lib/gate-scripts.ts';
import { rewriteGateScriptsThenPrune } from './lib/setup/file-updates.ts';
import { normalizePackageJson } from './lib/template/branding-normalizers.ts';

const failures: string[] = [];

const templateScripts: Record<string, string> = {
	'qc:status': 'bun scripts/smokestack/smokestack.ts --cache-status',
	'smoke:qc': 'bun scripts/smokestack/smokestack.ts',
	'smoke:qc:fast': 'bun scripts/smokestack/smokestack.ts --fast',
};
const appScripts: Record<string, string> = {
	'qc:status': 'bun scripts/smoke.ts --mode qc --cache-status',
	'smoke:qc': 'bun scripts/smoke.ts --mode qc',
	'smoke:qc:fast': 'bun scripts/smoke.ts --mode qc --fast',
};
const liveScripts = (
	JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
		scripts: Record<string, string>;
	}
).scripts;
for (const [task, command] of Object.entries(templateScripts)) {
	if (liveScripts[task] !== command) {
		failures.push(`${task} template command drifted from package.json`);
	}
}

for (const [task, rewrite] of Object.entries(GATE_SCRIPT_REWRITES)) {
	const templateForm = templateScripts[task];
	if (templateForm === undefined) {
		failures.push(`${task} has no template form in this test`);
		continue;
	}
	if (!rewrite.template.test(templateForm)) {
		failures.push(`${task} template form ${templateForm} no longer matches the table`);
	}
	if (rewrite.app !== appScripts[task]) {
		failures.push(`${task} app form drifted: table says ${rewrite.app}`);
	}
	// The app form must pass through the template pattern unchanged (idempotence).
	if (rewrite.template.test(rewrite.app)) {
		failures.push(`${task} app form matches the template pattern; the rewrite is not minimal`);
	}
	// A rogue command must not be rewritten or normalized away.
	const rogue = 'bun scripts/not-a-gate.ts';
	if (rewrite.template.test(rogue)) {
		failures.push(`${task} rewrites a rogue command`);
	}
}

const packageFor = (name: string, scripts: Record<string, string>) =>
	JSON.stringify({ name, scripts: { ...scripts, build: 'bun run build' } });
const normalizedTemplate = normalizePackageJson(
	packageFor('spernakit', templateScripts),
	{
		backendPort: '4100',
		description: 'template',
		frontendPort: '4200',
		name: 'Template',
		slug: 'spernakit',
	},
	true,
	'package.json',
);
const normalizedApp = normalizePackageJson(
	packageFor('v3476accept', appScripts),
	{
		backendPort: '4300',
		description: 'app',
		frontendPort: '4400',
		name: 'App',
		slug: 'v3476accept',
	},
	false,
	'package.json',
);
if (normalizedTemplate !== normalizedApp) {
	failures.push('template and app package.json differ after normalization');
}
const normalizedRogue = normalizePackageJson(
	packageFor('v3476accept', { 'smoke:qc': 'bun scripts/not-a-gate.ts' }),
	{
		backendPort: '4300',
		description: 'app',
		frontendPort: '4400',
		name: 'App',
		slug: 'v3476accept',
	},
	false,
	'package.json',
);
if (normalizedRogue === normalizedApp) {
	failures.push('a rogue smoke:qc command normalizes the same as the sanctioned app form');
}

// The shared helper setup calls before its missing-file pruning: rewriting in place proves the
// exact-form behavior the scaffold depends on, and the rogue case proves the prune cannot use
// it to keep a foreign command (Morticia #16566 Low).
const setupScripts: Record<string, string> = {
	build: 'bun run build',
	...templateScripts,
};
applyGateScriptRewrites(setupScripts);
for (const [task, rewrite] of Object.entries(GATE_SCRIPT_REWRITES)) {
	if (setupScripts[task] !== rewrite.app) {
		failures.push(`setup helper left ${task} as ${setupScripts[task]}`);
	}
}
if (setupScripts['build'] !== 'bun run build') {
	failures.push('setup helper touched an unrelated task');
}
// The consumer path (Roger 877403c8 Low): with the runner ABSENT as in a scaffolded app, the
// setup transform must keep both gate tasks - rewritten to the app commands - while a task
// naming a file that did not arrive is still pruned. A reordering of the real consumer would
// fail here, because the un-rewritten runner command names a file the predicate rejects.
const scaffoldScripts: Record<string, string> = {
	...templateScripts,
	'not-a-task': 'bun scripts/never-arrived.ts',
};
rewriteGateScriptsThenPrune(
	scaffoldScripts,
	(file) => file === './scripts/smoke.ts' || file === 'scripts/smoke.ts',
);
for (const [task, rewrite] of Object.entries(GATE_SCRIPT_REWRITES)) {
	if (scaffoldScripts[task] !== rewrite.app) {
		failures.push(
			`scaffold transform lost or mangled ${task}: ${String(scaffoldScripts[task])}`,
		);
	}
}
if (!('not-a-task' in scaffoldScripts)) {
	// expected: pruned. The assertion below reads better as the negative.
}
if ('not-a-task' in scaffoldScripts) {
	failures.push('a task naming an absent file must still be pruned');
}
/** The `tsc` commands a package script comes to, each with the package it runs in. */
function typeChecks(task: string, dir = ''): string[] {
	const file = new URL(`../${dir}package.json`, import.meta.url);
	const { scripts } = JSON.parse(readFileSync(file, 'utf8')) as {
		scripts: Record<string, string>;
	};
	return (scripts[task] ?? '').split(' && ').flatMap((command) => {
		const [, child, name = ''] = /^bun run (?:--cwd (\S+) )?(\S+)$/u.exec(command) ?? [];
		if (name !== '') return typeChecks(name, child === undefined ? dir : `${child}/`);
		return command.startsWith('bunx tsc') ? [`${dir}${command}`] : [];
	});
}

const BACKEND_TYPES = 'backend/bunx tsc';
const FRONTEND_TYPES = 'frontend/bunx tsc -p tsconfig.build.json';
const checkedByGate = typeChecks('typecheck');
for (const [task, expected] of Object.entries({
	build: [BACKEND_TYPES, FRONTEND_TYPES],
	'build:backend': [BACKEND_TYPES],
	'build:bundle': [],
	'build:frontend': [FRONTEND_TYPES],
})) {
	const found = typeChecks(task);
	if (found.join() !== expected.join()) {
		failures.push(`${task} type-checks [${found.join(', ')}], not [${expected.join(', ')}]`);
	}
	for (const command of expected) {
		if (!checkedByGate.includes(command)) failures.push(`typecheck leaves out ${command}`);
	}
}
const gateSteps = (
	JSON.parse(readFileSync(new URL('./smokestack/smokestack.json', import.meta.url), 'utf8')) as {
		qc: { steps: { name: string }[] };
	}
).qc.steps.map((step) => step.name);
const typesAt = gateSteps.indexOf('typecheck');
if (typesAt === -1 || typesAt > gateSteps.indexOf('build:bundle')) {
	failures.push('the gate must run typecheck, and then build:bundle');
}
const dockerfile = readFileSync(new URL('../Dockerfile', import.meta.url), 'utf8');
for (const command of [
	'RUN bunx tsc\n',
	'RUN bunx tsc -p tsconfig.build.json && bunx vite build\n',
]) {
	if (!dockerfile.replaceAll('\r\n', '\n').includes(command)) {
		failures.push(`the Dockerfile no longer has: ${command.trim()}`);
	}
}

if (failures.length > 0) {
	console.error('[FAIL] gate script mapping:');
	for (const failure of failures) console.error(`  - ${failure}`);
	exit(1);
}
console.log(
	`[OK] gate script mapping: ${Object.keys(GATE_SCRIPT_REWRITES).length} task(s), exact forms only, drift-equal.`,
);
