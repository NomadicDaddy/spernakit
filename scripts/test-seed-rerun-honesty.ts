/**
 * Gate: the seed rerun prints only credentials it actually applies (Roger #46412/#46415 Medium,
 * Steward #46609/#46846): db:seed over an already-seeded database generates and displays
 * nothing, and the non-TTY autoSeed pointer names the working reset rather than a bare rerun. The
 * credentials and their heading, the same in development and production, go to a console only.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { printSeedCredentialsToConsole } from '../backend/src/db/seedCredentialDisplay.ts';
import { formatCredentialsForDisplay } from '../backend/src/utils/auth/passwordGenerator.ts';

const failures: string[] = [];
function assert(condition: boolean, message: string): void {
	if (!condition) failures.push(message);
}

const root = resolve(import.meta.dir, '..');

// 1. Static: the users-exists guard runs BEFORE getSeedUsersWithPasswords in seed.ts.
const seedSource = readFileSync(`${root}/backend/src/db/seed.ts`, 'utf8');
const guardIdx = seedSource.indexOf('Users already exist - seeding skipped');
const genIdx = seedSource.indexOf('getSeedUsersWithPasswords(isProduction)');
assert(guardIdx > 0, 'seed.ts carries the users-exists guard');
assert(genIdx > guardIdx, 'credential generation comes after the guard');
assert(
	seedSource.includes('use the password-reset flow to recover access'),
	'the skip line points at the working recovery channel',
);

// 2. Static: autoSeed non-TTY pointer names the working reset, not a bare db:seed rerun.
const autoSource = readFileSync(`${root}/backend/src/db/autoSeed.ts`, 'utf8');
assert(
	autoSource.includes('displayed only on first start') &&
		autoSource.includes('password-reset flow'),
	'the non-TTY pointer is first-start-only and names the password-reset flow',
);
assert(!autoSource.includes('re-run seeding from a console'), 'the bare rerun advice is gone');

// 3. Live: the display's own heading appears on a console, and nowhere else.
const credentials = [{ password: 'made-up-password', username: 'admin' }];
const heading = formatCredentialsForDisplay([]).trim().split('\n')[0] ?? '';
assert(heading === '=== First Sign-Ins ===', `the heading is true in production, too: ${heading}`);

function shown(isTTY: boolean): string {
	const wasTTY = process.stdout.isTTY;
	const write = process.stdout.write.bind(process.stdout);
	let text = '';
	process.stdout.isTTY = isTTY;
	process.stdout.write = ((chunk: unknown) => {
		text += String(chunk);
		return true;
	}) as typeof process.stdout.write;
	try {
		printSeedCredentialsToConsole(credentials);
	} finally {
		process.stdout.write = write;
		process.stdout.isTTY = wasTTY;
	}
	return text;
}

const onConsole = shown(true);
assert(
	onConsole.includes(heading) && onConsole.includes('made-up-password'),
	`a console shows the credentials under their heading: ${onConsole}`,
);
assert(shown(false) === '', 'without a console the credentials are not printed');

if (failures.length > 0) {
	console.error(`[FAIL] seed rerun honesty: ${failures.length} assertion(s)`);
	for (const f of failures) console.error(`  - ${f}`);
	process.exit(1);
}
console.log('[OK] Seed rerun prints only what it applies; non-TTY pointer is first-start-only');
