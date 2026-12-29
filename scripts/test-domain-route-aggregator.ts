#!/usr/bin/env bun
/**
 * Gate: the template mounts its route groups through one typed aggregator, backend/src/routes/
 * domain.ts, and an application that adds its own groups the documented way keeps full type
 * inference in `ReturnType<typeof createApiApp>` (`.aidd/features/typed-domain-route-aggregator`).
 *
 * In this checkout (compile time, through scripts/tsconfig.json): DomainRoutes is inferred, not
 * any, and carries a template route.
 *
 * In an app initialized from HEAD with scripts/init.ts --no-install:
 *  1. The scaffold ships backend/src/routes/domain.ts, and its create-api-app.ts imports it and
 *     mounts it with exactly one .use() and imports no route group itself. No .templateoverrides
 *     entry names either file.
 *  2. With DEVELOPMENT.md's extension applied (a twelve-group app aggregator in routes/app.ts,
 *     mounted with one more .use() at the end of the domainRoutes chain), the backend typechecks
 *     with no TS2589 and a probe over `ReturnType<typeof createApiApp>` sees both a template route
 *     and the app's routes with their exact response types. Two `@ts-expect-error` lines in the
 *     probe are the control: if the types were any or missing, the typecheck would fail.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import type { DomainRoutes } from '../backend/src/routes/domain.ts';

import { appRoutesSource, extendDomainSource, probeSource } from './lib/domain-route-fixture.ts';
import { assertProbeTypePaths } from './lib/probe-type-path-cases.ts';
import { probeTypePaths } from './lib/probe-type-paths.ts';

type IsAny<T> = 0 extends 1 & T ? true : false;
type Expect<T extends true> = T;
export type DomainRoutesNotAny = Expect<
	IsAny<DomainRoutes['~Routes']> extends false ? true : false
>;
export type DomainRoutesHasTasks = Expect<
	'tasks' extends keyof DomainRoutes['~Routes'] ? true : false
>;

const repoRoot = resolve(import.meta.dir, '..');
const failures: string[] = [];
function assert(condition: boolean, message: string): void {
	if (!condition) failures.push(message);
}

/**
 * The smallest fleet manifest init registers into: an empty ExpectedConfigs block. The test writes
 * it into its temp folder, so it runs the same whether or not this checkout has spernakit.psd1 or
 * spernakit.psd1.example, and never reads or copies the gitignored manifest.
 */
const FIXTURE_MANIFEST = ['@{', '\tExpectedConfigs = @{', '\t}', '}', ''].join('\n');

function initProbeApp(workDir: string): null | string {
	const target = join(workDir, 'probe-app');
	const manifestCopy = join(workDir, 'spernakit.psd1');
	writeFileSync(manifestCopy, FIXTURE_MANIFEST);
	const init = Bun.spawnSync(
		[
			'bun',
			'scripts/init.ts',
			'--application',
			'domain-route-probe',
			'--target',
			target,
			'--name',
			'Domain Route Probe',
			'--description',
			'throwaway domain route aggregator probe',
			'--no-install',
			'--manifest',
			manifestCopy,
		],
		{ cwd: repoRoot, stderr: 'pipe', stdout: 'pipe' },
	);
	if (init.exitCode === 0) return target;
	failures.push(`init from HEAD failed: ${init.stdout.toString()}${init.stderr.toString()}`);
	return null;
}

function checkScaffold(target: string): string | undefined {
	const domainPath = join(target, 'backend/src/routes/domain.ts');
	assert(existsSync(domainPath), '1: the scaffold should ship backend/src/routes/domain.ts');
	const createApiApp = readFileSync(join(target, 'backend/src/create-api-app.ts'), 'utf8');
	assert(
		createApiApp.includes("import { domainRoutes } from './routes/domain.ts';"),
		'1: create-api-app.ts should import domainRoutes from routes/domain.ts',
	);
	assert(
		(createApiApp.match(/\.use\(domainRoutes\)/g) ?? []).length === 1,
		'1: create-api-app.ts should mount domainRoutes exactly once',
	);
	const groupImports = createApiApp.match(/from '\.\/routes\/(?!domain\.ts')[^']+'/g) ?? [];
	assert(
		groupImports.length === 0,
		`1: create-api-app.ts should import no route group, found ${groupImports.join(', ')}`,
	);
	const overrides = join(target, '.templateoverrides');
	const overrideText = existsSync(overrides) ? readFileSync(overrides, 'utf8') : '';
	assert(
		!/create-api-app\.ts|routes\/domain\.ts/.test(overrideText),
		'1: no .templateoverrides entry should be needed for route mounting',
	);
	return existsSync(domainPath) ? readFileSync(domainPath, 'utf8') : undefined;
}

function typecheckExtended(target: string, domainSource: string): void {
	const extended = extendDomainSource(domainSource);
	assert(
		extended !== null,
		"2: the scaffold's domainRoutes chain should mount workspaceRoutes and end with a .use()",
	);
	if (extended === null) return;
	writeFileSync(join(target, 'backend/src/routes/domain.ts'), extended);
	writeFileSync(join(target, 'backend/src/routes/app.ts'), appRoutesSource());
	writeFileSync(join(target, 'backend/src/domain-route-probe.ts'), probeSource());
	// --no-install leaves no dependencies. Resolve them from this checkout through compiler
	// options alone, so the probe app holds no link into this checkout and a leftover from a
	// killed run is inert. The workspace package resolves to the probe app's own shared/.
	const deps = [join(repoRoot, 'backend/node_modules'), join(repoRoot, 'node_modules')];
	const probeConfig = {
		compilerOptions: {
			paths: {
				...probeTypePaths(deps),
				'spernakit-shared': ['../shared/src/index.ts'],
			},
			typeRoots: deps.map((dir) => `${dir.replaceAll('\\', '/')}/@types`),
		},
		extends: './tsconfig.json',
	};
	writeFileSync(join(target, 'backend/tsconfig.probe.json'), JSON.stringify(probeConfig));
	// The probe app has no node_modules, so bunx would fall back to whatever tsc is on PATH. Run
	// this checkout's pinned compiler by path instead, and confirm it is the pinned version.
	const tscBin = join(repoRoot, 'node_modules/typescript/bin/tsc');
	const pinned = (
		JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8')) as {
			devDependencies?: Record<string, string>;
		}
	).devDependencies?.typescript;
	const version = Bun.spawnSync(['bun', tscBin, '--version'], { stdout: 'pipe' })
		.stdout.toString()
		.trim();
	assert(
		pinned !== undefined && version === `Version ${pinned}`,
		`2: the probe must typecheck with the pinned TypeScript ${pinned}, got "${version}"`,
	);
	const tsc = Bun.spawnSync(['bun', tscBin, '--noEmit', '-p', 'tsconfig.probe.json'], {
		cwd: join(target, 'backend'),
		stderr: 'pipe',
		stdout: 'pipe',
	});
	const output = tsc.stdout.toString() + tsc.stderr.toString();
	assert(
		tsc.exitCode === 0,
		`2: the extended backend should typecheck with the probe's assertions holding:\n${output}`,
	);
}

// 4: whose types the probe reads where a package has its own and an outdated @types package lies beside it.
assertProbeTypePaths(assert, join(repoRoot, 'node_modules/typescript/bin/tsc'));

// 3: the extension step is idempotent for a derived app that already followed the documented
// pattern (its own routes/app.ts mounted last), and still refuses a chain it cannot place.
// groundtruth hit the old refusal in its v3.53.20 gate (Carl #74903, #74934).
{
	// The shape of the scaffold's domain.ts the fixture edits: the Elysia import it inserts after,
	// and a domainRoutes chain ending at workspaceRoutes.
	const plain = [
		"import { Elysia } from 'elysia';",
		"import { workspaceRoutes } from './workspaces.ts';",
		'export const domainRoutes = new Elysia()',
		'\t.use(workspaceRoutes);',
		'',
	].join('\n');
	const once = extendDomainSource(plain);
	assert(
		once !== null &&
			once.includes("import { appRoutes } from './app.ts';\n") &&
			once.includes('\t.use(workspaceRoutes)\n\t.use(appRoutes);'),
		'3: a plain chain should gain the appRoutes import and .use(appRoutes)',
	);
	if (once !== null) {
		assert(
			extendDomainSource(once) === once,
			'3: an already-extended chain should be returned unchanged',
		);
	}
	assert(
		extendDomainSource('export const domainRoutes = base;\n') === null,
		'3: an unknown chain end should refuse',
	);
	// A derived app that mounts its own group after workspaceRoutes, with a comment between, as g5
	// does (Dave #89787): the fixture mounts after the app's group, and the chain keeps both.
	const appTail = [
		"import { Elysia } from 'elysia';",
		"import { workspaceRoutes } from './workspaces.ts';",
		'export const domainRoutes = new Elysia()',
		'\t.use(workspaceRoutes)',
		'\t// the app group',
		'\t.use(g5Routes);',
		'',
	].join('\n');
	assert(
		extendDomainSource(appTail)?.includes(
			'\t.use(workspaceRoutes)\n\t// the app group\n\t.use(g5Routes)\n\t.use(appRoutes);',
		) === true,
		"3: a chain that ends at the app's own group should gain .use(appRoutes) after it",
	);
	assert(
		extendDomainSource(appTail.replace('\t.use(workspaceRoutes)\n', '')) === null,
		'3: a chain without workspaceRoutes should refuse',
	);
	// Comments are not code (Roger 5Q-1, 5Q-3, #89884). A commented-out .use(...) between the real
	// mounts must not be taken for the chain's end, and a commented-out workspaceRoutes mount
	// counts for nothing.
	const commentedTail = appTail.replace(
		'\t// the app group\n',
		'\t/* example:\n\t.use(exampleRoutes);\n\t*/\n',
	);
	const extendedTail = extendDomainSource(commentedTail);
	assert(
		extendedTail?.includes('\t.use(g5Routes)\n\t.use(appRoutes);') === true &&
			extendedTail.includes('\t.use(exampleRoutes);\n\t*/') &&
			extendedTail.split('.use(appRoutes)').length === 2,
		'3: a commented-out .use() inside the chain should be skipped, and the fixture mounted last',
	);
	assert(
		extendDomainSource(
			appTail.replace('\t.use(workspaceRoutes)', '\t// .use(workspaceRoutes)'),
		) === null,
		'3: a commented-out workspaceRoutes mount should refuse',
	);
	// Nor is string content (Roger #89898): a semicolon inside a string must not end the chain, and
	// mount-shaped text inside a string is not a mount.
	const stringSemicolon = appTail.replace(
		'new Elysia()',
		'new Elysia({ name: "routes; local" })',
	);
	assert(
		extendDomainSource(stringSemicolon)?.includes('\t.use(g5Routes)\n\t.use(appRoutes);') ===
			true,
		'3: a semicolon inside a string in the chain should not end it',
	);
	assert(
		extendDomainSource(
			appTail.replace(
				'\t.use(workspaceRoutes)',
				"\t.use(new Elysia({ name: '.use(workspaceRoutes)' }))",
			),
		) === null,
		'3: a workspaceRoutes mount that is only text inside a string should refuse',
	);
}

const workDir = mkdtempSync(join(tmpdir(), 'spernakit-domain-routes-'));
try {
	const target = initProbeApp(workDir);
	const domainSource = target === null ? undefined : checkScaffold(target);
	if (target !== null && domainSource !== undefined) typecheckExtended(target, domainSource);
} finally {
	rmSync(workDir, { force: true, maxRetries: 3, recursive: true, retryDelay: 200 });
}

if (failures.length > 0) {
	console.error(`domain route aggregator: ${failures.length} failure(s)`);
	for (const failure of failures) console.error(`  - ${failure}`);
	process.exit(1);
}
console.log('domain route aggregator: all checks passed');
