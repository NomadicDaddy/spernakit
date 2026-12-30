#!/usr/bin/env bun
/**
 * Gate: a new production installation hands its first passwords over in a file that only the
 * account of the server can read, or it creates no account
 * (`.aidd/features/seed-password-change-enforcement`, criteria 2 and 13, and
 * `.aidd/features/demo-account-seeding`, criterion 18).
 *
 *  1. A production start writes the file once and new, for this account alone. Its passwords are the
 *     accounts' passwords, every account must change its own, and no output holds one.
 *  2. A folder that is not set, not a full path, missing or inside the application stops the seed,
 *     and so does a file that is there already, which stays as it is.
 *  3. A folder where the file can't be made private is refused before a password is written.
 *  4. An error halfway leaves no account and no file, and the next start works.
 *  5. Outside production there is no file, and the accounts follow the setting for the first
 *     sign-in, with the crawl account exempt.
 *  6. A database that has accounts is left alone, whatever the setting says.
 */
import { spawnSync } from 'node:child_process';
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { getConfig, initializeConfig } from '../backend/src/config/configLoader.ts';
import {
	createSecretFile,
	securePosixSecretPath,
} from '../backend/src/config/secretPermissions.ts';
import { writeFirstSignInsFile } from '../backend/src/db/firstSignInsFile.ts';
import { getDb } from '../backend/src/db/index.ts';
import { settings } from '../backend/src/db/schema/settings.ts';
import { users } from '../backend/src/db/schema/users.ts';
import { workspaceMembers, workspaces } from '../backend/src/db/schema/workspaces.ts';
import { createFirstAccounts } from '../backend/src/db/seed/firstAccounts.ts';
import { isOwnerOnly } from './lib/owner-only.ts';
import { startTempDatabase } from './lib/temp-db-app.ts';

const ROOT = resolve(import.meta.dir, '..');
const PREFIX = 'spernakit-first-sign-ins-';

let checks = 0;
function assert(condition: boolean, message: string): void {
	checks++;
	if (!condition) throw new Error(message);
}

initializeConfig();
const config = getConfig();
config.security.bcryptRounds = 4;
const FILE = `${config.app.slug}-first-sign-ins.txt`;
const folders = mkdtempSync(join(tmpdir(), PREFIX));

function newFolder(name: string): string {
	const folder = join(folders, name);
	mkdirSync(folder);
	return folder;
}

function configure(nodeEnv: typeof config.server.nodeEnv, folder: string): void {
	config.server.nodeEnv = nodeEnv;
	config.security.firstSignInsFolder = folder;
}

function messageOf(run: () => unknown): string {
	try {
		run();
	} catch (err) {
		return err instanceof Error ? err.message : String(err);
	}
	return '';
}

/** Run the seed in the open database and expect a refusal that creates nothing. */
function assertRefused(folder: string, reason: string, remedy: string): void {
	configure('production', folder);
	const message = messageOf(() => createFirstAccounts(getDb(), config));
	assert(message.startsWith('No account was created: '), `it stops for "${folder}": ${message}`);
	assert(message.includes(reason) && message.includes(remedy), `and says why: ${message}`);
	assert(getDb().select().from(users).all().length === 0, `no account exists: ${reason}`);
}

async function testProductionStart(): Promise<void> {
	const { dbPath, dispose } = startTempDatabase(ROOT, PREFIX);
	const folder = newFolder('start');
	const path = join(folder, FILE);
	const start = (at: string) => {
		const run = spawnSync(
			process.execPath,
			[join(ROOT, 'scripts/lib/first-sign-ins-probe.ts'), dbPath, at],
			{ cwd: ROOT, encoding: 'utf8', windowsHide: true },
		);
		return { output: `${run.stdout}${run.stderr}`, status: run.status };
	};

	const refused = start('');
	assert(refused.status === 1, 'without a folder the start fails');
	assert(refused.output.includes('security.firstSignInsFolder'), 'and names the setting');

	const { output, status } = start(folder);
	assert(status === 0, `the start works: ${output}`);
	assert(readdirSync(folder).join() === FILE, 'one file is in the folder');
	assert(isOwnerOnly(path), 'only this account can read it');
	const content = readFileSync(path, 'utf8');
	assert(content.includes('delete this file'), 'the file says that it has to go');
	assert(output.includes(FILE), 'the log says where the file is');

	const accounts = getDb().select().from(users).all();
	assert(accounts.length === 5, `five accounts exist, got ${accounts.length}`);
	for (const account of accounts) {
		const password = new RegExp(`^${account.username} +(\\S{24})$`, 'm').exec(content)?.[1];
		assert(password !== undefined, `the file holds the password of ${account.username}`);
		assert(
			Bun.password.verifySync(password ?? '', account.passwordHash),
			`and it is the password of ${account.username}`,
		);
		assert(!output.includes(password ?? ''), `no output holds it for ${account.username}`);
		assert(account.requiresPasswordChange, `${account.username} must change it`);
	}

	const again = start('');
	assert(again.status === 0, 'a database with accounts starts without the setting');
	assert(readFileSync(path, 'utf8') === content, 'and the file is as it was');
	await dispose();
}

async function testRefusals(): Promise<void> {
	const { dispose } = startTempDatabase(ROOT, PREFIX);
	assertRefused('', 'nothing says where', 'Set security.firstSignInsFolder');
	assertRefused('first-sign-ins', 'not a full path', 'Set security.firstSignInsFolder');
	assertRefused(join(folders, 'missing'), "doesn't exist", 'Create it.');
	assertRefused(ROOT, 'inside the application', 'Set security.firstSignInsFolder');
	assertRefused(join(ROOT, 'backend', 'src'), 'inside the application', 'Set security');
	const link = join(folders, 'link');
	symlinkSync(join(ROOT, 'docs'), link, process.platform === 'win32' ? 'junction' : 'dir');
	assertRefused(link, 'inside the application', 'Set security.firstSignInsFolder');

	const used = newFolder('used');
	writeFileSync(join(used, FILE), 'from a start that ended too early');
	assertRefused(used, 'passwords never worked', 'Delete it');
	assert(
		readFileSync(join(used, FILE), 'utf8') === 'from a start that ended too early',
		'the file that was there is untouched',
	);
	await dispose();
}

/** A mount that takes a change of permissions without an error and without an effect. */
function testFolderWithoutPermissions(): void {
	const folder = newFolder('without-permissions');
	let isWritten = false;
	const message = messageOf(() =>
		writeFirstSignInsFile(folder, 'app', [{ password: 'x', username: 'sysop' }], (path, text) =>
			createSecretFile(path, text, {
				secure: (file) =>
					securePosixSecretPath(file, 'file', {
						chmod: () => undefined,
						mode: () => 0o777,
						mountPoints: () => new Set([folder]),
					}),
				write: () => {
					isWritten = true;
				},
			}),
		),
	);
	assert(message.includes('for this account alone'), `the folder is refused: ${message}`);
	assert(!isWritten, 'no password was written');
	assert(readdirSync(folder).length === 0, 'and no file is left behind');
}

async function testAllOrNothing(): Promise<void> {
	const { dispose } = startTempDatabase(ROOT, PREFIX);
	const folder = newFolder('halfway');
	configure('production', folder);
	getDb().run(
		"CREATE TRIGGER fail_members BEFORE INSERT ON workspace_members BEGIN SELECT RAISE(ABORT, 'halfway'); END",
	);
	assert(messageOf(() => createFirstAccounts(getDb(), config)) !== '', 'the seed fails halfway');
	assert(getDb().select().from(users).all().length === 0, 'no account is left');
	assert(getDb().select().from(workspaces).all().length === 0, 'no workspace is left');
	assert(readdirSync(folder).length === 0, 'the file of this start is gone');

	getDb().run('DROP TRIGGER fail_members');
	assert(createFirstAccounts(getDb(), config)?.length === 5, 'the next start works');
	assert(getDb().select().from(workspaceMembers).all().length === 5, 'with all memberships');
	assert(existsSync(join(folder, FILE)), 'and with its file');

	rmSync(join(folder, FILE));
	assert(createFirstAccounts(getDb(), config) === null, 'accounts that exist stay alone');
	assert(readdirSync(folder).length === 0, 'and no file appears for them');
	await dispose();
}

/** Without a setting nobody must change a password; with it, everybody but the crawl account. */
async function testDevelopment(mustChange: boolean): Promise<void> {
	const { dispose } = startTempDatabase(ROOT, PREFIX);
	const folder = newFolder(`development-${String(mustChange)}`);
	configure('development', folder);
	getDb()
		.insert(settings)
		.values({
			key: 'authentication',
			value: JSON.stringify({ requirePasswordChange: mustChange }),
		})
		.run();
	assert(createFirstAccounts(getDb(), config)?.length === 5, 'development seeds five accounts');
	for (const account of getDb().select().from(users).all()) {
		const expected = mustChange && account.username !== 'sysop';
		assert(
			account.requiresPasswordChange === expected,
			`${account.username} follows the setting (${String(mustChange)})`,
		);
		assert(
			Bun.password.verifySync(`${account.username}123`, account.passwordHash),
			`${account.username} has its known password`,
		);
	}
	assert(readdirSync(folder).length === 0, 'development writes no file');
	await dispose();
}

const only = process.argv[2];
try {
	if (only === 'settings-on') {
		// The authentication settings are cached, so each state gets a process of its own.
		config.testing.crawlLoginEmail = 'sysop@example.com';
		await testDevelopment(true);
	} else {
		await testDevelopment(false);
		await testProductionStart();
		await testRefusals();
		testFolderWithoutPermissions();
		await testAllOrNothing();
		const run = spawnSync(process.execPath, [import.meta.path, 'settings-on'], {
			cwd: ROOT,
			encoding: 'utf8',
			windowsHide: true,
		});
		assert(run.status === 0, `with the setting on: ${run.stdout}${run.stderr}`);
	}
	console.log(
		`[OK] first sign-ins go into a private file or no account exists (${checks} checks)`,
	);
} catch (err) {
	console.error(`[FAIL] first sign-ins: ${err instanceof Error ? err.message : String(err)}`);
	process.exitCode = 1;
} finally {
	rmSync(folders, { force: true, recursive: true });
}
