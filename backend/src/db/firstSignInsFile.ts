/**
 * The file that hands the generated passwords of a production seed to the operator: written once,
 * new, into a folder of the operator's choice outside the application, and readable by the account
 * of the server alone. A server may have no window (a Windows service, a container), so nothing is
 * shown on a console, and nothing about the passwords is logged.
 *
 * @module firstSignInsFile
 */

import { lstatSync, realpathSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';

import { projectRoot } from '../config/configUtils.ts';
import { createSecretFile } from '../config/secretPermissions.ts';

const SETTING = 'security.firstSignInsFolder';

interface FirstSignIn {
	password: string;
	username: string;
}

/** A refusal: the seed stops before it creates an account, and the operator reads what to do. */
function refuse(reason: string, remedy: string, cause?: unknown): Error {
	return new Error(`No account was created: ${reason} ${remedy} Then start again.`, { cause });
}

/**
 * Whether a folder is `root` or lies in it. Folders are compared by the file system's own identity,
 * so another spelling, a mapped drive or a mount of the same folder is recognized.
 */
function isWithin(folder: string, root: string): boolean {
	const { dev, ino } = statSync(root, { bigint: true });
	for (let current = folder; ; current = dirname(current)) {
		const stats = statSync(current, { bigint: true });
		if (stats.dev === dev && stats.ino === ino) return true;
		if (dirname(current) === current) return false;
	}
}

/**
 * Check the folder for the file before anything is written.
 *
 * @param folder - `security.firstSignInsFolder` as configured
 * @throws Error saying what to change when the folder can't be used
 */
function assertUsableFolder(folder: string): void {
	const remedy = `Set ${SETTING} in the config file to a folder outside the application that exists.`;
	if (folder === '') {
		throw refuse('nothing says where to put the file with the first sign-ins.', remedy);
	}
	if (!isAbsolute(folder)) throw refuse(`${folder} is not a full path.`, remedy);
	if (!statSync(folder, { throwIfNoEntry: false })?.isDirectory()) {
		throw refuse(`the folder ${folder} doesn't exist.`, 'Create it.');
	}
	if ([resolve(folder), realpathSync(folder)].some((path) => isWithin(path, projectRoot))) {
		throw refuse(`${folder} is inside the application.`, remedy);
	}
}

/**
 * Write the first sign-ins into a new file that only this account can read.
 *
 * @param folder - `security.firstSignInsFolder` as configured
 * @param slug - The app's slug, which starts the file's name
 * @param signIns - The accounts the seed is about to create
 * @param create - Creates the file; replaceable so a test can use a folder without permissions
 * @returns The file's path
 * @throws Error saying what to do when the folder can't be used, the file exists or it can't be made
 *   private; no file is left behind then, and an existing one is never touched
 */
function writeFirstSignInsFile(
	folder: string,
	slug: string,
	signIns: FirstSignIn[],
	create: (path: string, content: string) => void = createSecretFile,
): string {
	assertUsableFolder(folder);
	const path = join(folder, `${slug}-first-sign-ins.txt`);
	if (lstatSync(path, { throwIfNoEntry: false })) {
		throw refuse(
			`${path} is there already, and the database has no accounts. The file belongs to an earlier database or another installation, or to a start that didn't finish. Its passwords don't work here.`,
			"Delete it if you don't need it, or move it away.",
		);
	}
	const lines = signIns.map((signIn) => `${signIn.username.padEnd(10)}  ${signIn.password}`);
	const content = [
		'First sign-ins',
		'',
		...lines,
		'',
		'Every account must choose a new password at its first sign-in.',
		'Sign in with each account, or remove the ones you do not need. Then delete this file.',
		'',
	].join('\n');
	try {
		create(path, content);
	} catch (err) {
		throw refuse(
			`the file with the first sign-ins could not be written for this account alone (${err instanceof Error ? err.message : String(err)}).`,
			`Check the permissions of ${folder}, or set ${SETTING} to another folder.`,
			err,
		);
	}
	return path;
}

export { writeFirstSignInsFile };
