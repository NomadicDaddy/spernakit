/**
 * Cases for `test:temp-db-teardown`: a gate that never reaches its `dispose` still leaves no
 * directory behind.
 *
 * Each case is a child process that opens a database through startTempDatabase or startFixture,
 * leaves a statement that nobody finalized, and ends without a dispose. Its directory must be gone,
 * and its exit code and error must be its own. Two controls show that the cases can fail: with the
 * exit handlers taken away the directory stays, and with a second connection holding the file
 * (Windows only) it stays with a [WARN], and the exit code is still the child's own. Two more
 * cases start the fixture in a folder that is gone by the end, the second without a temp folder too.
 */
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';

import { buildOsChildEnv } from '../../backend/src/config/configSecrets.ts';

type Assert = (condition: boolean, message: string) => void;

const HELPERS = ['database', 'fixture'] as const;
const PREFIX = 'spernakit-exit-cleanup-';

const ENDINGS = {
	'a normal end': { code: '', exit: 0, shows: '' },
	'a rejected promise': {
		code: `await Promise.reject(new Error('planted rejection'));`,
		exit: 1,
		shows: 'planted rejection',
	},
	'a thrown error': {
		code: `throw new Error('planted error');`,
		exit: 1,
		shows: 'planted error',
	},
	'process.exit(3)': { code: 'process.exit(3);', exit: 3, shows: '' },
} as const;

interface Outcome {
	dir: string;
	exit: number;
	output: string;
}

const START = {
	database: `
const { startTempDatabase } = await import(lib + '/temp-db-app.ts');
const { dir, dbPath } = startTempDatabase(root, prefix);`,
	fixture: `
const { startFixture } = await import(lib + '/auth-ordering-fixture.ts');
const { tmpDir: dir } = await startFixture(root, { disposable: true, rootPrefix: prefix });
const dbPath = dir + '/test.db';`,
} as const;

/** Runs a child that starts one helper, reports its directory and ends as told. */
async function endWithoutDispose(
	repoRoot: string,
	helper: (typeof HELPERS)[number],
	ending: string,
	cwd = repoRoot,
): Promise<Outcome> {
	const code = `
const [root, lib, prefix] = process.argv.slice(1);
const startDir = process.cwd();
${START[helper]}
const { getDb } = await import(root + '/backend/src/db/index.ts');
const { users } = await import(root + '/backend/src/db/schema/users.ts');
getDb().select().from(users).all();
console.log('DIR=' + dir);
${ending}`;
	const child = Bun.spawn([process.execPath, '-e', code, repoRoot, import.meta.dir, PREFIX], {
		cwd,
		// The system's variables only, and the temp folder under the name Linux reads.
		env: { ...buildOsChildEnv(), TMPDIR: tmpdir() },
		stderr: 'pipe',
		stdout: 'pipe',
		windowsHide: true,
	});
	const [out, err, exit] = await Promise.all([
		new Response(child.stdout).text(),
		new Response(child.stderr).text(),
		child.exited,
	]);
	return { dir: /^DIR=(.+)$/m.exec(out)?.[1]?.trim() ?? '', exit, output: out + err };
}

/** Removes what a control left behind, and nothing outside this file's own prefix. */
function removeLeftover(dir: string): void {
	if (dir.startsWith(join(tmpdir(), PREFIX)) && !dir.slice(tmpdir().length + 1).includes(sep)) {
		rmSync(dir, { force: true, maxRetries: 5, recursive: true, retryDelay: 200 });
	}
}

async function checkEnding(
	repoRoot: string,
	assert: Assert,
	helper: (typeof HELPERS)[number],
	name: keyof typeof ENDINGS,
): Promise<void> {
	const { code, exit, shows } = ENDINGS[name];
	const seen = await endWithoutDispose(repoRoot, helper, code);
	const label = `${helper}, ${name}`;
	assert(seen.dir !== '', `${label}: the child reports its directory (${seen.output})`);
	assert(!existsSync(seen.dir), `${label}: the directory is gone`);
	assert(seen.exit === exit, `${label}: exits ${String(exit)}, got ${String(seen.exit)}`);
	assert(seen.output.includes(shows), `${label}: its own error is still shown`);
	assert(!seen.output.includes('[WARN]'), `${label}: a clean removal warns about nothing`);
	removeLeftover(seen.dir);
}

/** Without the exit handlers the directory stays, so the cases above can fail. */
async function checkControl(repoRoot: string, assert: Assert): Promise<void> {
	const ending = `process.removeAllListeners('exit'); process.exit(3);`;
	const seen = await endWithoutDispose(repoRoot, 'database', ending);
	assert(existsSync(seen.dir), 'control: without the exit handler the directory stays');
	removeLeftover(seen.dir);
}

/** The working directory to go back to no longer exists: the directory goes, the exit code stays. */
async function checkLostStart(repoRoot: string, assert: Assert): Promise<void> {
	const start = mkdtempSync(join(tmpdir(), PREFIX));
	const ending = `
const { rmSync } = await import('node:fs');
rmSync(startDir, { recursive: true });
process.exit(3);`;
	const seen = await endWithoutDispose(repoRoot, 'fixture', ending, start);
	assert(!existsSync(start), `lost start: the child removes its first folder (${seen.output})`);
	assert(!existsSync(seen.dir), 'lost start: the directory is gone');
	assert(seen.exit === 3, `lost start: the exit code stays 3, got ${String(seen.exit)}`);
	removeLeftover(seen.dir);
	removeLeftover(start);
}

/** Neither the first folder nor the temp folder can be entered: the exit code stays all the same. */
async function checkNowhereToGo(repoRoot: string, assert: Assert): Promise<void> {
	const start = mkdtempSync(join(tmpdir(), PREFIX));
	const ending = `
const { rmSync } = await import('node:fs');
const { tmpdir } = await import('node:os');
rmSync(startDir, { recursive: true });
for (const name of ['TEMP', 'TMP', 'TMPDIR']) process.env[name] = startDir;
console.log('TEMP_MOVED=' + (tmpdir() === startDir));
process.exit(3);`;
	const seen = await endWithoutDispose(repoRoot, 'fixture', ending, start);
	assert(seen.output.includes('TEMP_MOVED=true'), `nowhere to go: ${seen.output}`);
	assert(seen.exit === 3, `nowhere to go: the exit code stays 3, got ${String(seen.exit)}`);
	// Windows can't remove the folder the process is still in; the removal is tried and says so.
	const isReported = seen.output.includes(`directory left behind: ${seen.dir}`);
	assert(
		!existsSync(seen.dir) || isReported,
		`nowhere to go: the directory goes, or a [WARN] names it (${seen.output})`,
	);
	removeLeftover(seen.dir);
	removeLeftover(start);
}

/** A directory that can't be removed is reported, and the child's exit code stays its own. */
async function checkHeld(repoRoot: string, assert: Assert): Promise<void> {
	const ending = `
const { Database } = await import('bun:sqlite');
globalThis.holder = new Database(dbPath);
globalThis.holder.query('SELECT 1').get();
process.exit(3);`;
	const seen = await endWithoutDispose(repoRoot, 'database', ending);
	assert(existsSync(seen.dir), 'held: with a handle held, the directory is still there');
	assert(
		seen.output.includes(`[WARN] temp database directory left behind: ${seen.dir}`),
		`held: a [WARN] names the directory (${seen.output})`,
	);
	assert(seen.exit === 3, `held: the exit code stays 3, got ${String(seen.exit)}`);
	removeLeftover(seen.dir);
}

/** Run every case, one helper after the other and its endings side by side. */
export async function checkExitCleanup(repoRoot: string, assert: Assert): Promise<void> {
	const names = Object.keys(ENDINGS) as (keyof typeof ENDINGS)[];
	for (const helper of HELPERS) {
		await Promise.all(names.map((name) => checkEnding(repoRoot, assert, helper, name)));
	}
	await checkControl(repoRoot, assert);
	await checkLostStart(repoRoot, assert);
	await checkNowhereToGo(repoRoot, assert);
	if (process.platform === 'win32') await checkHeld(repoRoot, assert);
}
