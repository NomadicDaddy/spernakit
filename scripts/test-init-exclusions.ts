#!/usr/bin/env bun
/**
 * Init-from-HEAD copy control: a new app receives the complete locked Smokestack delivery,
 * excludes retired paths, and keeps its copied consumer imports and script targets consistent.
 */
import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';
import {
	copyFileSync,
	existsSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

import { isFileExcluded, isInitExcluded } from './lib/template/exclusions.ts';

const repoRoot = resolve(import.meta.dir, '..');

/** Retired and template-only paths must not appear beside the delivered tree. */
const forbidden = [
	'scripts/smokestack.ts',
	'scripts/lib/smokestack',
	'scripts/lib/shared-core',
	'scripts/shared-core-manifest.json',
	'scripts/sync-shared-core.ts',
	'smokestack.json',
	'smokestack.lock',
	'scripts/test-init-exclusions.ts',
	'scripts/test-init-lockfile-branding.ts',
	'scripts/check-fleet-manifest.ts',
];

/** App-facing smokestack files the template owes every initialized app. */
const required = [
	'scripts/smokestack/smokestack.ts',
	'scripts/smokestack/lib/smokestack',
	'scripts/smokestack/lib/shared-core',
	'scripts/smokestack/shared-core-manifest.json',
	'scripts/smokestack/sync-shared-core.ts',
	'scripts/smokestack/smokestack.json',
	'scripts/smokestack/smokestack.lock',
	'scripts/smokestack/check-leak-guard.sh',
	'scripts/smokestack/run-bash.ts',
	'scripts/smokestack/hooks/pre-commit',
	'scripts/smokestack/hooks/leak-guard-setup.sh',
	'scripts/smokestack/lib/license-core',
	'scripts/smokestack/check-script-targets.ts',
	'scripts/smokestack/check-destructive-confirmation.ts',
];

function verifyLockedCopy(target: string): void {
	const listed = Bun.spawnSync(['git', '-C', repoRoot, 'ls-files', 'scripts/smokestack/'], {
		stderr: 'pipe',
		stdout: 'pipe',
		windowsHide: true,
	});
	assert.equal(listed.exitCode, 0, listed.stderr.toString());
	const paths = listed.stdout.toString().trim().split('\n').filter(Boolean);
	assert(paths.length > 0, 'the source must have a nonempty delivered tree');
	for (const path of paths) {
		assert(
			readFileSync(join(target, path)).equals(readFileSync(join(repoRoot, path))),
			`init changed or omitted delivered bytes: ${path}`,
		);
	}
	const lockPath = 'scripts/smokestack/smokestack.lock';
	assert(readFileSync(join(target, lockPath)).equals(readFileSync(join(repoRoot, lockPath))));
	const lock = JSON.parse(readFileSync(join(target, lockPath), 'utf8')) as {
		groups: Record<string, { files: Record<string, { sha256: string }> }>;
	};
	let checked = 0;
	for (const group of Object.values(lock.groups)) {
		for (const [path, file] of Object.entries(group.files)) {
			const bytes = readFileSync(join(target, path));
			assert.equal(createHash('sha256').update(bytes).digest('hex'), file.sha256, path);
			checked++;
		}
	}
	assert(checked > 0, 'the copied lock must verify a nonempty delivery');
}

function run(args: string[], cwd: string): { exitCode: number; output: string } {
	const proc = Bun.spawnSync(['bun', ...args], { cwd, stderr: 'pipe', stdout: 'pipe' });
	return {
		exitCode: proc.exitCode ?? 1,
		output: proc.stdout.toString() + proc.stderr.toString(),
	};
}

function tsFiles(dir: string): string[] {
	return readdirSync(dir, { recursive: true })
		.map((entry) => entry.toString())
		.filter((entry) => entry.endsWith('.ts') && !entry.endsWith('.d.ts'))
		.map((entry) => join(dir, entry));
}

const workDir = mkdtempSync(join(tmpdir(), 'spernakit-init-exclusions-'));
try {
	const target = join(workDir, 'probe-app');
	// Point the manifest write at a copy so the fleet registry in this checkout is untouched.
	const manifestCopy = join(workDir, 'spernakit.psd1');
	const localManifest = join(repoRoot, 'spernakit.psd1');
	copyFileSync(
		existsSync(localManifest) ? localManifest : `${localManifest}.example`,
		manifestCopy,
	);

	const init = Bun.spawnSync(
		[
			'bun',
			'scripts/init.ts',
			'--application',
			'init-exclusions-probe',
			'--target',
			target,
			'--name',
			'Init Exclusions Probe',
			'--description',
			'throwaway init-from-HEAD exclusion probe',
			'--no-install',
			'--manifest',
			manifestCopy,
		],
		{ cwd: repoRoot, stderr: 'pipe', stdout: 'pipe' },
	);
	const initOutput = init.stdout.toString() + init.stderr.toString();
	assert(
		init.exitCode === 0,
		`init from HEAD failed (exit ${String(init.exitCode)}):\n${initOutput}`,
	);

	const landed = forbidden.filter((path) => existsSync(join(target, path)));
	assert(
		landed.length === 0,
		`init from HEAD seeded retired or template-only paths into a new app: ${landed.join(
			', ',
		)}. The exclusion list in scripts/lib/template/exclusions.ts is stale against HEAD.`,
	);

	const missing = required.filter((path) => !existsSync(join(target, path)));
	assert(
		missing.length === 0,
		`init from HEAD withheld app-facing smokestack files: ${missing.join(
			', ',
		)}. The delivered tree must be copied as a whole.`,
	);
	verifyLockedCopy(target);
	const hook = join(target, 'scripts/smokestack/hooks/pre-commit');
	writeFileSync(hook, 'tampered copy');
	assert.throws(() => verifyLockedCopy(target), 'a corrupted copied hook must be rejected');
	copyFileSync(join(repoRoot, 'scripts/smokestack/hooks/pre-commit'), hook);
	verifyLockedCopy(target);

	// A new app gets the seeded overrides, never the source checkout's own: run from a derived
	// app's checkout, init would otherwise hand the new app that app's KEEPs (Carl #88902).
	assert(
		isInitExcluded('.templateoverrides'),
		"init must not copy the source's .templateoverrides",
	);
	assert(
		readFileSync(join(target, '.templateoverrides'), 'utf8').includes('# Seeded by init.ts'),
		'the new app should carry the seeded .templateoverrides',
	);

	// sync-template-features.ts, which apps run as check:template-features, imports lib/fleet, so
	// lib/fleet must be copied AND drift-managed: a drift-only copy rots while its importer moves on.
	// check-fleet-manifest.ts backs only the templateOnly check:fleet-manifest, so init withholds it.
	assert(
		existsSync(join(target, 'scripts/lib/fleet/manifest.ts')) &&
			!isFileExcluded('scripts/lib/fleet/manifest.ts'),
		'scripts/lib/fleet/ must be copied into a new app and compared by drift',
	);
	assert(
		isInitExcluded('scripts/check-fleet-manifest.ts'),
		'check-fleet-manifest.ts must be template-only',
	);

	// Self-consistency of the copy, scoped to the failure class this control exists for: the
	// consumer files the template copies (license/destructive/setup tooling) must not import a
	// smokestack module the exclusions withheld. A whole-tree import sweep would false-positive on
	// doc examples and story fixtures, so the sweep covers the consumer families named in the
	// review, with .js specifiers resolving to their compiled neighbours.
	const importPattern = /from\s+'(\.[^']+)'/g;
	const consumerPattern =
		/[\\/]scripts[\\/](lib[\\/](third-party-licenses|setup|fleet)[\\/]|test-destructive-|sync-template-features\.ts$)/;
	const unresolved: string[] = [];
	for (const file of tsFiles(join(target, 'scripts'))) {
		const normalized = file.replaceAll('\\', '/');
		if (!consumerPattern.test(normalized)) continue;
		const text = readFileSync(file, 'utf8');
		for (const match of text.matchAll(importPattern)) {
			const specifier = match[1];
			if (specifier === undefined) continue;
			const resolved = resolve(dirname(file), specifier);
			const candidates = [
				resolved,
				`${resolved}.ts`,
				`${resolved}.tsx`,
				`${resolved}.js`,
				join(resolved, 'index.ts'),
			];
			if (candidates.some((candidate) => existsSync(candidate))) continue;
			unresolved.push(`${file} imports ${specifier}`);
		}
	}
	assert(
		unresolved.length === 0,
		`copied consumer scripts import files the exclusions withheld (first 10): ${unresolved
			.slice(0, 10)
			.join('; ')}`,
	);

	// The probe's own script-targets check runs on its raw copy (pre-setup, so templateOnly script
	// entries still name excluded files). Every unresolved target must therefore be an
	// init-excluded path: a path that is neither present nor excluded is a script the template
	// ships to apps broken - the failure class the reviews named.
	const targets = run(['scripts/smokestack/check-script-targets.ts'], target);
	const unresolvedTargets = [...targets.output.matchAll(/names ([^,]+), which does not exist/g)]
		.map((match) => match[1]?.replaceAll('\\', '/'))
		.filter((path): path is string => path !== undefined);
	const wrongfullyWithheld = unresolvedTargets.filter(
		(path) => !existsSync(join(target, path)) && !isInitExcluded(path),
	);
	assert(
		targets.exitCode === 0 || wrongfullyWithheld.length === 0,
		`check-script-targets in the initialized app names paths that are neither present nor template-only: ${wrongfullyWithheld.join(
			', ',
		)}\n${targets.output}`,
	);

	console.log(
		'OK init-from-HEAD: locked delivery verified, tamper refused, retired paths absent, imports resolve, script targets check',
	);
} finally {
	rmSync(workDir, { force: true, recursive: true });
}
