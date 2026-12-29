#!/usr/bin/env bun
/**
 * Regression coverage for temp-database gates leaving their directory behind
 * (remediation-20261121-temp-database-gates-leave-their-directory-behind-on-windows).
 *
 * Every in-process gate built on scripts/lib/temp-db-app.ts left its directory, holding test.db,
 * test.db-shm and test.db-wal, in the user temp folder on Windows, and a silent catch hid it. The
 * cause was the migration runner: its pre-migration backup prepared a VACUUM INTO statement and
 * never finalized it, and bun:sqlite's close() defers the real close while a statement is alive,
 * so the closed migration connection kept the files open (EBUSY). backend/src/db/index.ts'
 * backupDatabaseTo had the same pattern on the application connection. The second holder, found by
 * the full gate (#68553): Drizzle's bun-sqlite driver prepares a statement for every query and
 * never finalizes it, so closeDatabase() left the application connection open too, until it
 * closed with close(true), which finalizes outstanding statements (Roger #68595).
 *
 * It asserts:
 *  1. A real startTempDatabase run (migrations, open, one Drizzle query, dispose) removes exactly
 *     the directory it created, and warns about nothing.
 *  2. The control, on Windows only, where an open handle blocks deletion: with a second
 *     connection still holding the database, dispose leaves the directory and prints a [WARN]
 *     naming that exact path and its error code. It does not throw, so a leftover
 *     cannot turn a gate red. On other platforms an open handle does not block removal, so the
 *     control cannot apply there and is reported as skipped.
 *  3. dispose removes nothing it did not create: a sibling directory with the same prefix survives.
 *  4. A check that cannot tell is not taken as absence (Roger #68491): when the no-follow check
 *     fails with anything but ENOENT, removal is reported as "could not be confirmed" with the
 *     exact path and that code, never as clean, and without throwing.
 *  5. A gate that ends without its dispose leaves nothing behind either, whether it throws, rejects,
 *     exits or just ends (lib/exit-cleanup-cases.ts).
 *
 * Absence here is asserted the same strict way: lstat must fail with ENOENT.
 */
import { Database } from 'bun:sqlite';
import { lstatSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { getDb } from '../backend/src/db/index.ts';
import { users } from '../backend/src/db/schema/users.ts';
import { checkExitCleanup } from './lib/exit-cleanup-cases.ts';
import { initializeIsolatedConfig } from './lib/isolated-config.ts';
import { removeCreatedDirectory, startTempDatabase } from './lib/temp-db-app.ts';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PREFIX = 'spernakit-temp-db-teardown-';
const failures: string[] = [];
let checks = 0;
function assert(condition: boolean, message: string): void {
	checks += 1;
	if (!condition) failures.push(message);
}

/** Whether a path is proven absent: a no-follow check fails with ENOENT, and nothing else. */
function absent(path: string): boolean {
	try {
		lstatSync(path);
		return false;
	} catch (err) {
		return (err as NodeJS.ErrnoException).code === 'ENOENT';
	}
}

/** Whether a path is proven present: a no-follow check succeeds. */
function present(path: string): boolean {
	try {
		lstatSync(path);
		return true;
	} catch {
		return false;
	}
}

/** Runs fn with console.warn captured, and returns what it printed. */
async function capturingWarnings<T>(
	fn: () => Promise<T>,
): Promise<{ result: T; warnings: string[] }> {
	const warnings: string[] = [];
	const original = console.warn;
	console.warn = (...args: unknown[]) => {
		warnings.push(args.map(String).join(' '));
	};
	try {
		return { result: await fn(), warnings };
	} finally {
		console.warn = original;
	}
}

async function run(): Promise<void> {
	initializeIsolatedConfig();

	// 1. A real run removes exactly its own directory, after an ordinary Drizzle query, as every
	//    gate makes one.
	const sibling = mkdtempSync(join(tmpdir(), PREFIX));
	const first = startTempDatabase(repoRoot, PREFIX);
	assert(present(first.dir), 'startTempDatabase creates the directory it reports');
	assert(
		first.dbPath === join(first.dir, 'test.db'),
		'the database file is inside the reported directory',
	);
	getDb().select().from(users).all();
	const clean = await capturingWarnings(() => first.dispose());
	assert(absent(first.dir), `the created directory is gone after dispose: ${first.dir}`);
	assert(
		clean.warnings.length === 0,
		`a clean dispose warns about nothing, got ${JSON.stringify(clean.warnings)}`,
	);

	// 3. Nothing it did not create is touched.
	assert(present(sibling), 'a sibling directory dispose did not create survives');
	rmSync(sibling, { force: true, recursive: true });

	// 4. An inconclusive check is reported, never taken as absence.
	const unsure = mkdtempSync(join(tmpdir(), PREFIX));
	const denied = (): never => {
		throw Object.assign(new Error('simulated access failure'), { code: 'EACCES' });
	};
	let threw = false;
	const inconclusive = await capturingWarnings(async () => {
		try {
			removeCreatedDirectory(unsure, denied);
		} catch {
			threw = true;
		}
	});
	assert(!threw, 'an inconclusive check does not throw');
	assert(
		inconclusive.warnings.some(
			(w) =>
				w.startsWith('[WARN]') &&
				w.includes('could not be confirmed') &&
				w.includes(unsure) &&
				w.endsWith('(EACCES)'),
		),
		`an inconclusive check warns with the path and its code, got ${JSON.stringify(inconclusive.warnings)}`,
	);
	assert(
		!inconclusive.warnings.some((w) => w.includes('left behind')),
		'an inconclusive check does not claim the directory was left behind',
	);
	assert(absent(unsure), 'the inconclusive case still removed its real directory');

	// 2. The control: a held handle leaves the directory, reported and never thrown.
	if (process.platform === 'win32') {
		const held = startTempDatabase(repoRoot, PREFIX);
		const holder = new Database(held.dbPath);
		holder.query('SELECT 1').get();
		const { warnings } = await capturingWarnings(() => held.dispose());
		assert(present(held.dir), 'with a handle held, the directory is still there');
		const line = warnings.find(
			(w) => w.startsWith('[WARN]') && w.includes('left behind') && w.includes(held.dir),
		);
		assert(
			line !== undefined,
			`a [WARN] names the exact directory, got ${JSON.stringify(warnings)}`,
		);
		const code = /\(([A-Z]+)\)$/.exec(line ?? '')?.[1] ?? '';
		assert(
			code !== '' && code !== 'UNKNOWN',
			`the [WARN] carries the error code, got "${code}"`,
		);
		holder.close();
		try {
			rmSync(held.dir, { force: true, recursive: true });
		} catch {
			// Reported by the assertion below; the run must still print every failure.
		}
		assert(
			absent(held.dir),
			'the control cleans up its own directory once the handle is released',
		);
	} else {
		console.log(
			'[SKIP] held-handle control: an open handle does not block removal on this platform',
		);
	}

	// 5. The ways out that never reach a dispose.
	await checkExitCleanup(repoRoot, assert);

	if (failures.length === 0) {
		console.log(`[OK] temp-db-teardown: ${String(checks)} assertions.`);
		process.exit(0);
	}
	console.error('[FAIL] temp-db-teardown:');
	for (const failure of failures) console.error(' -', failure);
	process.exit(1);
}

run().catch((err: unknown) => {
	console.error('Fatal error in test-temp-db-teardown:', err);
	process.exit(1);
});
