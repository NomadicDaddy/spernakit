#!/usr/bin/env bun
/**
 * Destructive Confirmation Check
 *
 * Enforces: ASSERT-020 (spernakit) / WEB-007 (aidd) -- destructive user actions (delete, revoke,
 * impersonate, purge) MUST require an explicit confirmation step before dispatch.
 *
 * Scans every .tsx file under `frontend/src` for destructive call sites and verifies that each one
 * has confirmation evidence the gate can resolve, or a waiver that says why it cannot.
 *
 * A destructive call site is one of two things:
 *
 * - an **inline destructive request** — a `method: 'DELETE'` option, or an endpoint literal naming
 *   a destructive verb; or
 * - a **destructive mutation dispatch** — `deleteThing.mutate(...)`, `revokeKey.mutateAsync(...)`,
 *   and the rest of the same shape.
 *
 * The second form is the one that matters, and it was missing. This gate looked only for the
 * first, and both carriers have since moved their requests behind a typed API client: the DELETE
 * now lives in `frontend/src/api/*.ts`, the mutation in `frontend/src/hooks/*.ts`, and only the
 * dispatch remains in the component. The patterns matched **zero lines in spernakit's own
 * frontend** while eight real destructive dispatches sat in it, and the gate reported `[OK]` on
 * every run. Rule 5 of `gate-conventions.md` (docs/reference/ in smokestack, scripts/smokestack/docs/
 * where delivered) exists for exactly that: a gate that found nothing looks the same as a gate
 * that looked at nothing, which is why the pass line below
 * carries the count and why zero sites in a frontend that has mutations is a failure.
 *
 * Usage:
 *   bun scripts/check-destructive-confirmation.ts
 *   bun run check:destructive-confirmation
 *
 * smokestack owns this file and delivers it with `bun run shared-core:write`. Change it in
 * smokestack; every repository that takes it holds a byte-identical copy.
 */
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { env, exit } from 'node:process';
import { fileURLToPath } from 'node:url';

import { codeOnly } from './lib/destructive/comments.ts';
import { hasConfirmationEvidence } from './lib/destructive/evidence.ts';
import {
	type BadWaiver,
	badWaivers,
	coveringMarker,
	reportWaivers,
	WAIVER_MARKER,
} from './lib/destructive/waivers.ts';

/**
 * The repository this file is delivered into: the parent of the nearest `scripts` directory above
 * it. Not "one level up", so the answer holds whether the file sits in scripts/ or deeper. With no
 * such directory it refuses rather than answer the drive root, which would put the whole drive in
 * scope.
 */
function repositoryRoot(dir: string): string {
	let at = resolve(dir);
	while (basename(at) !== 'scripts') {
		if (dirname(at) === at) throw new Error(`no scripts directory above ${resolve(dir)}`);
		at = dirname(at);
	}
	return dirname(at);
}

const DEFAULT_PROJECT_ROOT = repositoryRoot(fileURLToPath(new URL('.', import.meta.url)));

const SKIP_DIRS = new Set(['.aidd', '.git', 'coverage', 'data', 'dist', 'logs', 'node_modules']);

/**
 * The verbs that make an action destructive. Unchanged from the version of this gate that only
 * read endpoint literals: this rewrite changes where the gate looks, not what it considers
 * destructive, so no call site becomes a finding because the vocabulary grew.
 */
const DESTRUCTIVE_VERBS = 'delete|remove|revoke|purge|impersonate|wipe|destroy';

const DESTRUCTIVE_PATTERNS = [
	/method:\s*['"]DELETE['"]/i,
	// Endpoint literals are matched under any API prefix. The original pattern required
	// `/api/v1/`, which is spernakit's; a gate that ships to a repository versioning its API
	// differently would have gone quiet without saying so.
	new RegExp(`['"]/[^'"]*(?:${DESTRUCTIVE_VERBS})[^'"]*['"]`, 'i'),
	new RegExp(`\\b[\\w.]*(?:${DESTRUCTIVE_VERBS})\\w*\\.(?:mutate|mutateAsync)\\s*\\(`, 'i'),
];

/** A frontend with none of these has no mutation layer, which is the one honest reason for zero. */
const MUTATION_PATTERN = /useMutation|mutate\(|mutateAsync\(/;

interface Violation {
	content: string;
	file: string;
	line: number;
}

interface FileResult {
	mutations: boolean;
	sites: number;
	violations: Violation[];
	waivers: BadWaiver[];
}

function* walkDir(dir: string): Generator<string> {
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		if (SKIP_DIRS.has(entry.name)) continue;
		const fullPath = join(dir, entry.name);
		if (entry.isDirectory()) yield* walkDir(fullPath);
		else if (entry.isFile() && entry.name.endsWith('.tsx')) yield fullPath;
	}
}

function checkFile(projectRoot: string, filePath: string): FileResult {
	const content = readFileSync(filePath, 'utf-8');
	const relativePath = relative(projectRoot, filePath).replace(/\\/g, '/');
	const lines = content.split('\n');
	const result: FileResult = { mutations: false, sites: 0, violations: [], waivers: [] };

	if (!MUTATION_PATTERN.test(content)) return result;
	result.mutations = true;

	// Sites and evidence are read from the code, waivers from the raw lines. A waiver lives in a
	// comment by definition, so the two views are not interchangeable: reading markers out of the
	// code view would find none, and reading evidence out of the raw text is what let a comment
	// naming a dialog stand in for the dialog. See `comments.ts` for the faults that came of it.
	const code = codeOnly(lines);
	// Sites are found with string contents kept: the method and endpoint patterns match quoted text,
	// which the evidence view blanks. Comments are dropped from both views.
	const sitesView = codeOnly(lines, { keepStrings: true });

	const used = new Set<number>();
	for (const [index, line] of sitesView.entries()) {
		if (!line) continue;
		if (!DESTRUCTIVE_PATTERNS.some((pattern) => pattern.test(line))) continue;

		result.sites += 1;
		if (hasConfirmationEvidence(code, index)) continue;
		const marker = coveringMarker(lines, index);
		if (marker !== null) {
			used.add(marker);
			continue;
		}
		result.violations.push({
			content: (lines[index] ?? line).trim(),
			file: relativePath,
			line: index + 1,
		});
	}

	result.waivers = badWaivers(relativePath, lines, used);
	return result;
}

/** `onSkip` is told why when there is nothing to check; only the entry below passes it. */
export function runDestructiveConfirmation(
	projectRoot = DEFAULT_PROJECT_ROOT,
	onSkip?: (reason: string) => void,
): number {
	const skip = (reason: string): number => {
		console.log(`[SKIP] ${reason}`);
		onSkip?.(reason);
		return 0;
	};
	const frontendSrc = join(projectRoot, 'frontend', 'src');
	try {
		statSync(frontendSrc);
	} catch {
		return skip(`No frontend source directory at ${relative(projectRoot, frontendSrc)}.`);
	}

	let sites = 0;
	let mutationFiles = 0;
	const violations: Violation[] = [];
	const waivers: BadWaiver[] = [];

	for (const filePath of walkDir(frontendSrc)) {
		const result = checkFile(projectRoot, filePath);
		if (result.mutations) mutationFiles += 1;
		sites += result.sites;
		violations.push(...result.violations);
		waivers.push(...result.waivers);
	}

	if (waivers.length > 0) {
		reportWaivers(waivers);
		return 1;
	}

	if (sites === 0) {
		// Rule 5. The distinction the gate can actually make is whether the frontend has a mutation
		// layer at all: none means there is nothing destructive to dispatch and the skip is true,
		// while mutations present and no destructive site among them means these patterns have
		// stopped describing this codebase. That second state is the one this gate spent releases in.
		if (mutationFiles === 0) return skip('No mutation call sites under frontend/src.');
		console.error(
			'[FAIL] No destructive call sites found, but frontend/src dispatches mutations.\n',
		);
		console.error(
			'  Either every destructive action was removed, or the patterns in this gate no ' +
				'longer match how this frontend dispatches one. Check the second before believing ' +
				'the first: a gate that examines nothing passes every run.',
		);
		return 1;
	}

	if (violations.length > 0) {
		console.error(
			`[FAIL] ${violations.length} destructive call site(s) with no confirmation, of ${sites} examined:\n`,
		);
		for (const violation of violations) {
			console.error(`- ${violation.file}:${violation.line} ${violation.content}`);
		}
		console.error(
			'\nDispatch a destructive action from a handler a confirmation dialog invokes, or ' +
				`mark the line with '${WAIVER_MARKER} <reason>' when the ` +
				'confirmation is real but takes a form this gate cannot see.',
		);
		return 1;
	}

	console.log(`[OK] ${sites} destructive call site(s) examined, all confirmed`);
	return 0;
}

if (import.meta.main) {
	// The runner's skip report (gate-conventions.md): taken here, and kept from anything this starts.
	const skipReport = env['SMOKESTACK_SKIP_REPORT'];
	delete env['SMOKESTACK_SKIP_REPORT'];
	exit(
		runDestructiveConfirmation(undefined, (reason) => {
			if (skipReport !== undefined) writeFileSync(skipReport, `${reason}\n`);
		}),
	);
}
