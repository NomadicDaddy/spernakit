#!/usr/bin/env bun
/**
 * Regression coverage for release notes leaving out shipped changes committed as build or chore
 * (remediation-20261126-release-notes-omit-shipped-build-and-chore-changes).
 *
 * v3.52.3's generated notes dropped 3.52.1's Bun 1.4.5 move (build) and 3.52.2's dependency
 * updates (chore), because later notes listed conventional commits and skipped those types. A
 * Spernakit release's notes now come from its CHANGELOG.md sections since the predecessor.
 *
 * Builds a throwaway git repository with the real scripts/release-notes.ts and its changelog
 * helper, a fixture changelog for 1.0.0 to 1.0.3, and commits typed feat, build(bun), chore(deps)
 * and an unlisted fix, tagged v1.0.0 and v1.0.3. It asserts:
 *  1. release.yml's own invocation (tag and --out, no --prev) writes exactly the [1.0.3], [1.0.2]
 *     and [1.0.1] sections, in order and unchanged, then the compare link: the build- and
 *     chore-typed changes are there, [1.0.0] and the unlisted commit are not.
 *  2. The sections are read from the tagged commit, so an uncommitted changelog edit doesn't show.
 *  3. A tag with no changelog heading, a predecessor with none, and a predecessor listed above the
 *     tag each fail with a clear message and no notes file.
 *  4. The unpublished baseline (--no-previous) still renders the complete entry.
 *  5. A derived app (package name not spernakit) still gets commit-based notes.
 *  6. The predecessor is the newest earlier version on origin: a tag that is only in the clone is
 *     passed over, one that is only on origin asks for a fetch, and without origin the two flags
 *     still work.
 */
import { spawnSync } from 'node:child_process';
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { renderChangelogRange } from './lib/release-changelog.ts';

const ROOT = resolve(import.meta.dir, '..');
const REPO_URL = 'https://github.com/example/fixture';
const failures: string[] = [];
let checks = 0;

function assert(condition: boolean, message: string): void {
	checks += 1;
	if (!condition) failures.push(message);
}

function section(version: string, date: string, body: string): string {
	return `## [${version}] - ${date}\n\n${body}\n`;
}

const S100 = section('1.0.0', '2026-11-01', '### Added\n\n- First release.');
const S101 = section(
	'1.0.1',
	'2026-11-02',
	'### Changed\n\n- Moved to Bun 1.4.5 (a build-typed commit).',
);
const S102 = section(
	'1.0.2',
	'2026-11-03',
	'### Changed\n\n- Updated the fleet dependencies (a chore-typed commit).',
);
const S103 = section('1.0.3', '2026-11-04', '### Added\n\n- A new feature.');
const changelogOf = (...sections: string[]): string => `# Changelog\n\n${sections.join('\n')}`;

function run(dir: string, command: string, args: string[]): { status: number; stderr: string } {
	const result = spawnSync(command, args, { cwd: dir, encoding: 'utf8', windowsHide: true });
	return { status: result.status ?? 1, stderr: result.stderr };
}

function git(dir: string, ...args: string[]): void {
	const result = run(dir, 'git', [
		'-c',
		'user.name=fixture',
		'-c',
		'user.email=fixture@example.test',
		'-c',
		'commit.gpgsign=false',
		'-c',
		'tag.gpgsign=false',
		'-c',
		'core.hooksPath=',
		...args,
	]);
	if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${result.stderr}`);
}

function commit(dir: string, message: string, changelog?: string, other?: string): void {
	if (changelog !== undefined) writeFileSync(join(dir, 'docs/template/CHANGELOG.md'), changelog);
	if (other !== undefined) writeFileSync(join(dir, 'notes.txt'), other);
	git(dir, 'add', '-A');
	git(dir, 'commit', '-q', '-m', message);
}

function setPackage(dir: string, name: string): void {
	writeFileSync(join(dir, 'package.json'), `${JSON.stringify({ name, repository: REPO_URL })}\n`);
}

/** Beside the clone's own files, which git status doesn't matter for here. */
function originOf(dir: string): string {
	return `${dir}-origin`.replaceAll('\\', '/');
}

function makeFixture(): string {
	const dir = mkdtempSync(join(tmpdir(), 'spernakit-release-notes-'));
	mkdirSync(join(dir, 'scripts/lib'), { recursive: true });
	mkdirSync(join(dir, 'docs/template'), { recursive: true });
	copyFileSync(join(ROOT, 'scripts/release-notes.ts'), join(dir, 'scripts/release-notes.ts'));
	copyFileSync(
		join(ROOT, 'scripts/lib/release-changelog.ts'),
		join(dir, 'scripts/lib/release-changelog.ts'),
	);
	setPackage(dir, 'spernakit');
	git(dir, 'init', '-q');
	commit(dir, 'feat: first release', changelogOf(S100));
	git(dir, 'tag', 'v1.0.0');
	commit(dir, 'build(bun): move to Bun 1.4.5', changelogOf(S101, S100));
	commit(dir, 'chore(deps): update the fleet dependencies', changelogOf(S102, S101, S100));
	commit(dir, 'fix: an unlisted tweak', undefined, 'tweak\n');
	commit(dir, 'feat: a new feature', changelogOf(S103, S102, S101, S100));
	git(dir, 'tag', 'v1.0.3');
	commit(dir, 'docs: no changelog entry', undefined, 'later\n');
	git(dir, 'tag', 'v1.0.4');
	git(dir, 'tag', 'v0.9.0', 'v1.0.0');
	git(dir, 'init', '-q', '--bare', originOf(dir));
	git(dir, 'remote', 'add', 'origin', originOf(dir));
	git(dir, 'push', '-q', 'origin', '--tags');
	// Published nowhere, and newer than the real predecessor of v1.0.3.
	git(dir, 'tag', 'v1.0.2', 'v1.0.3~2');
	return dir;
}

/** Runs the copied script; returns its exit status, stderr and the notes file, if written. */
function notes(
	dir: string,
	...args: string[]
): { file: null | string; status: number; stderr: string } {
	const out = join(dir, 'release-notes.md');
	rmSync(out, { force: true });
	const result = run(dir, 'bun', ['scripts/release-notes.ts', ...args, '--out', out]);
	return { ...result, file: existsSync(out) ? readFileSync(out, 'utf8') : null };
}

function checkTemplateRange(dir: string): void {
	// Uncommitted, so only a read of the working tree could show it.
	const path = join(dir, 'docs/template/CHANGELOG.md');
	writeFileSync(
		path,
		readFileSync(path, 'utf8').replace(
			'- A new feature.',
			'- A new feature.\n- An uncommitted local edit.',
		),
	);
	const expected = `${`${S103}\n${S102}\n${S101}`.trim()}\n\n**Full Changelog**: ${originOf(dir)}/compare/v1.0.0...v1.0.3\n`;
	const result = notes(dir, 'v1.0.3');
	assert(
		result.status === 0,
		`release.yml's invocation exits 0 (got ${String(result.status)}: ${result.stderr})`,
	);
	assert(
		result.file === expected,
		`the notes are exactly [1.0.3], [1.0.2], [1.0.1] and the compare link (got ${JSON.stringify(result.file)})`,
	);
	const text = result.file ?? '';
	assert(
		text.includes('Moved to Bun 1.4.5') && text.includes('fleet dependencies'),
		'the build- and chore-typed changes are in the notes',
	);
	assert(
		!text.includes('## [1.0.0]') && !text.includes('unlisted tweak'),
		"neither the predecessor's section nor an unlisted commit is in the notes",
	);
	assert(
		!text.includes('uncommitted local edit'),
		'the sections are read from the tagged commit, not the working tree',
	);
}

function checkFailures(dir: string): void {
	const cases: [string[], string][] = [
		[['v1.0.4'], 'no entry for 1.0.4'],
		[['v1.0.3', '--prev', 'v0.9.0'], 'no entry for the previous release 0.9.0'],
	];
	for (const [args, message] of cases) {
		const result = notes(dir, ...args);
		assert(
			result.status !== 0 && result.stderr.includes(message) && result.file === null,
			`${args.join(' ')} fails with "${message}" and writes no notes`,
		);
	}
	let order = '';
	try {
		renderChangelogRange(changelogOf(S103, S102, S101, S100), 'v1.0.0', 'v1.0.3');
	} catch (err) {
		order = err instanceof Error ? err.message : String(err);
	}
	assert(
		order.includes('so the range is empty'),
		'a predecessor listed above the tag is refused',
	);
}

function checkBaselineAndDerived(dir: string): void {
	const baseline = notes(dir, 'v1.0.0', '--no-previous');
	assert(
		baseline.status === 0 && (baseline.file ?? '').includes('- First release.'),
		'the unpublished baseline still renders the complete entry',
	);
	setPackage(dir, 'derived-app');
	const derived = notes(dir, 'v1.0.3', '--prev', 'v1.0.0');
	const text = derived.file ?? '';
	assert(
		derived.status === 0 &&
			text.includes('a new feature') &&
			text.includes('2 omitted as build/chore/ci plumbing'),
		'a derived app still gets commit-based notes',
	);
	assert(!text.includes('## [1.0.3]'), "a derived app's notes don't use the template changelog");
}

function checkPredecessor(dir: string): void {
	const local = notes(dir, 'v1.0.3', '--prev', 'v1.0.2');
	assert(
		local.status === 0 && !(local.file ?? '').includes('## [1.0.2]'),
		`--prev takes a tag that is only in the clone (got ${String(local.status)}: ${local.stderr})`,
	);
	git(dir, 'tag', '-d', 'v1.0.0');
	const unfetched = notes(dir, 'v1.0.3');
	assert(
		unfetched.status !== 0 && unfetched.stderr.includes('git fetch origin tag v1.0.0'),
		`a predecessor only on origin asks for a fetch (got ${unfetched.stderr})`,
	);
	git(dir, 'fetch', '-q', 'origin', 'tag', 'v1.0.0');
	git(dir, 'remote', 'remove', 'origin');
	const offline = notes(dir, 'v1.0.3');
	assert(
		offline.status !== 0 &&
			offline.stderr.includes('--prev') &&
			offline.stderr.includes('--no-previous') &&
			offline.file === null,
		`without origin the error names both flags (got ${offline.stderr})`,
	);
	assert(notes(dir, 'v1.0.3', '--prev', 'v1.0.0').status === 0, '--prev needs no origin');
}

const fixture = makeFixture();
try {
	checkTemplateRange(fixture);
	checkFailures(fixture);
	checkPredecessor(fixture);
	checkBaselineAndDerived(fixture);
} finally {
	rmSync(fixture, { force: true, recursive: true });
	rmSync(originOf(fixture), { force: true, recursive: true });
}

if (failures.length === 0) {
	console.log(`[OK] release-notes-changelog: ${String(checks)} assertions.`);
	process.exit(0);
}
console.error('[FAIL] release-notes-changelog:');
for (const failure of failures) console.error(' -', failure);
process.exit(1);
