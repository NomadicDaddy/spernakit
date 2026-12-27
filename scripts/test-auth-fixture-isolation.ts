#!/usr/bin/env bun
/**
 * Gate: the auth fixture's disposable boot is isolated from the checkout and always cleans up
 * (`.aidd/features/remediation-20261202-auth-fixture-boots-disposable-and-always-cleans-up`).
 *
 *  1. A relative configDir, and the checkout's config/ under any alias, are refused before
 *     anything is created.
 *  2. A disposable boot runs in its own temp root and config directory, deletes the shell's
 *     slug-derived secret environment names before the config loads, and signs with real P-256
 *     keys: a signed claim reads /auth/me (200), an anonymous request is refused (401).
 *  3. seedUserId finds each seeded role and refuses one the seed does not carry.
 *  4. After dispose: the working directory is restored and the temp root is gone.
 *  5. A boot failed at the slug read, config load, migration and after init cleans up each time.
 *     Only this run's own temp roots count: one that another app's gate makes meanwhile doesn't.
 *  6. Split-secret routing works from the overridden directory with generated material only.
 *  7. The project's config/ and non-database data/ files are metadata-identical before and after,
 *     read live on every run (the step is uncached); an unreadable directory fails.
 */
import { resolve } from 'node:path';
import { exit } from 'node:process';

import type { UserRole } from '../backend/src/types/roles.ts';

import { getConfig } from '../backend/src/config/configLoader.ts';
import { get, seedUserId, startFixture } from './lib/auth-ordering-fixture.ts';
import { readSlug } from './lib/disposable-env.ts';
import {
	captureProjectPaths,
	expectCheckoutConfigRefused,
	expectFailureCleanupHolds,
	expectLeakCheckSeesOnlyItsOwn,
	expectProjectPathsUntouched,
	expectRootRemoved,
	expectSecretsRoutingHolds,
} from './lib/fixture-failure-cleanup.ts';

const repoRoot = resolve(import.meta.dir, '..');
const failures: string[] = [];
function fail(message: string): void {
	failures.push(message);
}

const projectBefore = captureProjectPaths(repoRoot);
const cwdBefore = process.cwd();

// 1: a relative configDir is refused, and no temp root appears for it; so is the checkout config/.
let refused = false;
try {
	await startFixture(repoRoot, { configDir: 'relative/config' });
} catch (err) {
	refused = (err as Error).message.includes('configDir must be absolute');
}
if (!refused) fail('1: a relative configDir must be refused as relative');
if (process.cwd() !== cwdBefore) fail('1: a refused configDir must not move the working directory');
await expectCheckoutConfigRefused(repoRoot, fail);

// 2: a generated stand-in for an inherited shell secret; the boot must delete it unread.
const slug = readSlug(repoRoot);
const inherited = `${slug.toUpperCase().replace(/-/g, '_')}_COOKIE_SECRET`;
// Long enough to pass the cookie secret's 32-character minimum, so a boot that consumed it would
// start and fail the check below by name, rather than crash in config validation.
const standIn = `inherited-probe-${String(process.pid)}`.padEnd(48, '-');
process.env[inherited] = standIn;

const fixture = await startFixture(repoRoot, { disposable: true });
try {
	if (fixture.slug !== slug) fail(`2: the fixture slug should be ${slug}, got ${fixture.slug}`);
	if (resolve(process.cwd()) !== resolve(fixture.tmpDir)) {
		fail('2: a disposable boot must run in its own temp root');
	}
	if (process.env[inherited] !== undefined) {
		fail(`2: ${inherited} must be deleted from the environment before the config loads`);
	}
	if (getConfig().security.cookieSecret === standIn) {
		fail('2: the config must not consume an inherited secret environment value');
	}
	const signed = await get(fixture.app, '/api/v1/auth/me', {
		id: seedUserId('ADMIN'),
		role: 'ADMIN',
	});
	if (signed.status !== 200) {
		fail(
			`2: a claim signed with the fixture's keys must read /auth/me, got ${String(signed.status)}`,
		);
	}
	const anonymous = await get(fixture.app, '/api/v1/auth/me');
	if (anonymous.status !== 401) {
		fail(`2: an anonymous /auth/me must be refused with 401, got ${String(anonymous.status)}`);
	}

	// 3: every seeded role resolves; a role the seed lacks is refused by name.
	for (const role of ['SYSOP', 'ADMIN', 'MANAGER', 'OPERATOR', 'VIEWER'] as const) {
		if (!Number.isInteger(seedUserId(role))) fail(`3: seedUserId(${role}) must return an id`);
	}
	const missingRole = 'NOT_A_SEEDED_ROLE' as UserRole;
	let missingRefused = false;
	try {
		seedUserId(missingRole);
	} catch (err) {
		missingRefused = (err as Error).message.includes(missingRole);
	}
	if (!missingRefused) fail('3: seedUserId must refuse, by name, a role SEED_USERS lacks');
} finally {
	delete process.env[inherited];
	await fixture.dispose();
}

// 4: dispose restored the working directory and removed the root.
if (process.cwd() !== cwdBefore) fail('4: dispose must restore the original working directory');
expectRootRemoved(fixture.tmpDir, fail);

// 5 to 7.
await expectFailureCleanupHolds(repoRoot, fail);
await expectLeakCheckSeesOnlyItsOwn(repoRoot, fail);
await expectSecretsRoutingHolds(repoRoot, slug, fail);
expectProjectPathsUntouched(projectBefore, repoRoot, fail);

if (failures.length > 0) {
	console.error(`[FAIL] auth-fixture-isolation: ${String(failures.length)} failure(s)`);
	for (const failure of failures) console.error(`  - ${failure}`);
	exit(1);
}
console.log(
	'[OK] auth-fixture-isolation: the disposable boot is isolated and signs with real keys, seedUserId resolves every seeded role, and every failed boot, the normal dispose and the secrets routing leave the project paths and temp roots clean.',
);
