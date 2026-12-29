/**
 * Windows cases for `test:acl-child-environment`: the owner-only repair of config secrets
 * (`secureSecretPath`) names this account by SID and runs only System32's programs.
 *
 * Each case repairs a folder and a file of its own in a child process whose environment it controls.
 *
 *  1. Without USERNAME, both end owner-only, by SID.
 *  2. With whoami.exe missing, the repair refuses, names the cause, and changes no permission.
 *     icacls.exe is there, so a repair that takes the account's name would go through and fail this.
 *  3. With an icacls.exe and a whoami.exe planted first on PATH, neither runs. A control starts the
 *     planted icacls.exe by its bare name first, which shows that the trap works.
 *  4. Accounts that SDDL shortens to two letters count under their full SID: the built-in
 *     Administrator, whose app must start as well, and groups that the repair has to remove.
 *
 * Every fixture stays under one temporary root, and the child refuses any path outside it.
 */
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, delimiter, join } from 'node:path';

import { buildOsChildEnv, system32Program } from '../../backend/src/config/configSecrets.ts';
import { assertWindowsPrivate, windowsDaclSddl } from '../../backend/src/config/windowsAccess.ts';
import { verifyPrivateDacl } from '../../backend/src/config/windowsDaclParse.ts';
import { currentWindowsSid } from '../../backend/src/config/windowsPrograms.ts';

type Assert = (condition: boolean, message: string) => void;

interface Fixture {
	dir: string;
	file: string;
}

const SECRET_PERMISSIONS = join(import.meta.dir, '../../backend/src/config/secretPermissions.ts');

/**
 * Runs in the child: repairs a folder and its file, never anything outside the given root. The case
 * without USERNAME first makes sure that the name really can't be read.
 */
const REPAIR = `
const { sep } = require('node:path');
const [module, root, dir, file, name] = process.argv.slice(1);
for (const path of [dir, file]) {
	if (!path.startsWith(root + sep)) throw new Error('outside the test root');
}
if (name === 'no-username') {
	const known = require('node:os').userInfo().username;
	if (known !== '') throw new Error('the account name is still known');
}
const { secureSecretPath } = await import(module);
try {
	secureSecretPath(dir, 'directory');
	secureSecretPath(file, 'file');
} catch (err) {
	console.log(err.message);
	process.exit(3);
}
`;

function repairInChild(root: string, fixture: Fixture, env: NodeJS.ProcessEnv) {
	const { dir, file } = fixture;
	const args = ['-e', REPAIR, SECRET_PERMISSIONS, root, dir, file, basename(dir)];
	return spawnSync(process.execPath, args, { encoding: 'utf8', env, windowsHide: true });
}

/** A folder with a file that Everyone may read, so that there is something to repair. */
function makeFixture(root: string, name: string): Fixture {
	const dir = join(root, name);
	const file = join(dir, 'fixture.json');
	mkdirSync(dir);
	writeFileSync(file, '{"token":"fixture-only"}');
	const granted = spawnSync(
		system32Program('icacls.exe'),
		[dir, '/grant', '*S-1-1-0:(OI)(CI)R'],
		{
			windowsHide: true,
		},
	);
	if (granted.status !== 0) throw new Error(`could not prepare the fixture ${name}`);
	return { dir, file };
}

function isPrivate(path: string): boolean {
	try {
		assertWindowsPrivate(path);
		return true;
	} catch {
		return false;
	}
}

function checkWithoutUserName(root: string, assert: Assert): void {
	const fixture = makeFixture(root, 'no-username');
	assert(!isPrivate(fixture.dir) && !isPrivate(fixture.file), 'the fixture starts out broad');
	// Empty, not left out: a Windows child gets its parent's USERNAME when `env` has none.
	const child = repairInChild(root, fixture, { ...buildOsChildEnv(), USERNAME: '' });
	assert(
		child.status === 0,
		`without USERNAME the repair succeeds (${child.stdout}${child.stderr})`,
	);
	assert(isPrivate(fixture.dir), 'without USERNAME the folder ends owner-only, by SID');
	assert(isPrivate(fixture.file), 'without USERNAME the file ends owner-only, by SID');
}

function checkWithoutSid(root: string, assert: Assert): void {
	const fixture = makeFixture(root, 'no-sid');
	const systemRoot = join(root, 'windows-without-whoami');
	mkdirSync(join(systemRoot, 'System32'), { recursive: true });
	copyFileSync(system32Program('icacls.exe'), join(systemRoot, 'System32', 'icacls.exe'));
	const before = [windowsDaclSddl(fixture.dir), windowsDaclSddl(fixture.file)];
	const env = { ...buildOsChildEnv(), SystemRoot: systemRoot, USERNAME: process.env['USERNAME'] };
	const child = repairInChild(root, fixture, env);
	assert(child.status === 3, `without a SID the repair refuses (exit ${String(child.status)})`);
	assert(
		child.stdout.includes("Cannot read the current account's SID"),
		`the refusal names its cause (${child.stdout.trim()})`,
	);
	assert(!child.stdout.includes('fixture-only'), 'the refusal quotes no content');
	const after = [windowsDaclSddl(fixture.dir), windowsDaclSddl(fixture.file)];
	assert(Bun.deepEquals(before, after), 'a refused repair leaves both permissions as they were');
}

/** Builds a program that only writes the marker file, and plants it under both names. */
async function plantPrograms(root: string, marker: string): Promise<string> {
	const planted = join(root, 'planted');
	mkdirSync(planted);
	const entry = join(root, 'planted.ts');
	writeFileSync(entry, `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'ran');\n`);
	const outfile = join(planted, 'icacls.exe');
	const built = await Bun.build({ compile: { outfile }, entrypoints: [entry] });
	if (!built.success) throw new Error('could not build the planted program');
	copyFileSync(outfile, join(planted, 'whoami.exe'));
	return planted;
}

async function checkPlantedPrograms(root: string, assert: Assert): Promise<void> {
	const fixture = makeFixture(root, 'planted-path');
	const marker = join(root, 'planted-ran.txt');
	const planted = await plantPrograms(root, marker);
	const osEnv = buildOsChildEnv();
	const env = { ...osEnv, PATH: `${planted}${delimiter}${osEnv['PATH'] ?? ''}` };

	const bareName = `require('node:child_process').spawnSync('icacls', { windowsHide: true })`;
	spawnSync(process.execPath, ['-e', bareName], { env, windowsHide: true });
	assert(existsSync(marker), 'control: a bare icacls runs the planted program');
	rmSync(marker, { force: true });

	const child = repairInChild(root, fixture, env);
	assert(
		child.status === 0,
		`the repair succeeds beside planted programs (${child.stdout.trim()})`,
	);
	assert(!existsSync(marker), 'no planted program runs during the repair');
	assert(isPrivate(fixture.dir) && isPrivate(fixture.file), 'and both end owner-only');
}

function icacls(path: string, ...change: string[]): void {
	const run = spawnSync(system32Program('icacls.exe'), [path, ...change], { windowsHide: true });
	if (run.status !== 0) throw new Error(`could not prepare ${path}: ${change.join(' ')}`);
}

function checkShortenedAccounts(root: string, assert: Assert): void {
	// This machine's accounts share this one's SID up to the last number.
	const administrator = currentWindowsSid().replace(/-\d+$/, '-500');
	const own = makeFixture(root, 'administrator');
	icacls(own.file, '/grant:r', `*${administrator}:F`);
	icacls(own.file, '/inheritance:r');
	let refused = '';
	try {
		verifyPrivateDacl(windowsDaclSddl(own.file), administrator, own.file);
	} catch (err) {
		refused = String(err);
	}
	assert(refused === '', `the built-in Administrator's own file counts as private (${refused})`);

	// IIS_IUSRS and Remote Desktop Users, which SDDL writes as IS and RD.
	const shared = makeFixture(root, 'short-names');
	for (const group of ['S-1-5-32-568', 'S-1-5-32-555'])
		icacls(shared.dir, '/grant', `*${group}:R`);
	const before = windowsDaclSddl(shared.dir);
	assert(before.includes(';S-1-5-32-568)'), `IIS_IUSRS is read in full (${before})`);
	const child = repairInChild(root, shared, buildOsChildEnv());
	assert(
		child.status === 0,
		`the repair removes groups with short names (${child.stdout.trim()})`,
	);
	assert(isPrivate(shared.dir), 'and the folder ends owner-only');
}

/**
 * Restores the inherited permissions first, so that a failed case can't leave a folder nobody can
 * delete. The owner may always do that, and it needs no SID, which the failed case may have broken.
 */
function removeRoot(root: string): void {
	spawnSync(system32Program('icacls.exe'), [root, '/reset', '/T', '/C', '/Q'], {
		windowsHide: true,
	});
	rmSync(root, { force: true, maxRetries: 5, recursive: true, retryDelay: 200 });
}

/** Run every case; does nothing away from Windows, where there is no icacls. */
export async function checkAclHardening(assert: Assert): Promise<void> {
	if (process.platform !== 'win32') return;
	const root = mkdtempSync(join(tmpdir(), 'spernakit-acl-hardening-'));
	try {
		checkWithoutUserName(root, assert);
		checkWithoutSid(root, assert);
		checkShortenedAccounts(root, assert);
		await checkPlantedPrograms(root, assert);
	} finally {
		removeRoot(root);
	}
}
