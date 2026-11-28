#!/usr/bin/env bun
/**
 * Regression test for backup-plaintext-intermediates-stage-outside-archive-dir: no plaintext
 * database bytes are ever visible in the backup directory.
 *
 * Runs the real backup, restore and re-encryption code against a migrated temporary database and
 * an existing backup directory that was given broad access first.
 * 1. Paused just before publication (the probe wraps the StagingArea the job is handed and runs
 *    before the real publish), an encrypted, compressed backup has its raw, gzip and encrypted
 *    files only in an owner-only job folder under `.staging/`. The listing shows nothing new, and
 *    the backup directory holds no new file.
 * 2. A full createBackup publishes exactly one `.backup.db.gz.enc`. Every name that appeared in the
 *    backup directory while it ran was `.staging` or that archive, and the job folder is gone.
 * 3. With encryption on, a plaintext `.backup.db` in the backup directory is not listed; with it
 *    off, it is.
 * 4. Restoring the published archive brings back its rows. The emergency copy is published as an
 *    encrypted archive, no plaintext name ever appears, and staging is left empty.
 * 5. A failed backup (missing source database, or a publication that throws) and a failed restore
 *    (an archive that cannot be decrypted) leave no staged files and no new archive.
 * 6. Key rotation re-encrypts in staging: no `.plain` or partial file appears beside the archive.
 * 7. A restore path inside `.staging/` is refused.
 * 4b, 8, 9, 10 (scripts/lib/backup-staging-recovery-cases.ts, Roger #70210, Morticia #70221): the
 *    emergency archive holds the replaced rows; a linked `.staging` is refused; a restore that
 *    cannot keep its recovery copy stops before the swap; leftovers of unfinished jobs are swept
 *    while a running process's folder is kept. Case 1 also checks the parent was repaired.
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { exit } from 'node:process';

import { getConfig, initializeConfig } from '../backend/src/config/configLoader.ts';
import { runAutoMigrations } from '../backend/src/db/autoMigrate.ts';
import { closeDatabase, getDb, initializeDatabase } from '../backend/src/db/index.ts';
import { users } from '../backend/src/db/schema/users.ts';
import { createBackup, restoreFromBackup } from '../backend/src/services/backup/backupCore.ts';
import { reEncryptAllBackups } from '../backend/src/services/backup/backupEncryptionService.ts';
import { listBackups } from '../backend/src/services/backup/backupLifecycleService.ts';
import {
	performBackupCopy,
	postProcessBackup,
} from '../backend/src/services/backup/backupOperations.ts';
import { openStagingArea, type StagingArea } from '../backend/src/services/backup/backupStaging.ts';
import { isOwnerOnly, makePermissive, recordNames } from './lib/backup-staging-probe.ts';
import {
	checkEmergencyCopy,
	leftoverSweep,
	linkRefusal,
	unkeepableRecovery,
} from './lib/backup-staging-recovery-cases.ts';

const KEY_A = 'a1'.repeat(32);
const KEY_B = 'b2'.repeat(32);
const ENCRYPTED_ARCHIVE = /^[\w.-]+\.backup\.db(\.gz)?\.enc$/;
const failures: string[] = [];
let checks = 0;

function assert(condition: boolean, message: string): void {
	checks += 1;
	if (!condition) failures.push(message);
}

const tmp = mkdtempSync(join(tmpdir(), 'spernakit-backup-staging-'));
const dbPath = join(tmp, 'app.db');
const backupDir = join(tmp, 'backups');
const stagingRoot = join(backupDir, '.staging');

const emails = (): string[] =>
	getDb()
		.select({ email: users.email })
		.from(users)
		.all()
		.map((row) => row.email)
		.sort();
const addUser = (name: string): void => {
	getDb()
		.insert(users)
		.values({ email: `${name}@example.com`, passwordHash: 'x', role: 'VIEWER', username: name })
		.run();
};
const stagedLeft = (): string[] => (existsSync(stagingRoot) ? readdirSync(stagingRoot) : []);
const onlyFinished = (names: string[]): string[] =>
	names.filter((name) => name !== '.staging' && !ENCRYPTED_ARCHIVE.test(name));
const recoveryContext = { addUser, assert, backupDir, emails, stagedLeft, stagingRoot, tmp };

function setup(): void {
	initializeConfig();
	const config = getConfig();
	config.database.url = `file:${dbPath}`;
	config.database.backup = { ...config.database.backup, compress: true, encrypt: true };
	config.database.backup.location = backupDir;
	config.security.backupEncryptionKey = KEY_A;
	delete config.security.backupEncryptionKeyPrevious;
	runAutoMigrations(dbPath, resolve('backend', 'drizzle'));
	initializeDatabase(dbPath);
	addUser('kept');
	mkdirSync(backupDir);
	makePermissive(backupDir);
}

async function pausedBeforePublication(): Promise<void> {
	const real = openStagingArea();
	let probed = false;
	const paused: StagingArea = {
		...real,
		publish: (stagedPath, finalName) => {
			probed = true;
			const jobFiles = readdirSync(join(stagedPath, '..')).sort();
			assert(
				jobFiles.length === 3,
				`1: raw, gzip and encrypted staged, got ${jobFiles.join(',')}`,
			);
			assert(isOwnerOnly(join(stagedPath, '..')), '1: the job folder is owner-only');
			assert(isOwnerOnly(stagingRoot), '1: the staging root is owner-only');
			assert(
				isOwnerOnly(backupDir),
				'1: the permissive backup directory, the staging parent, was repaired owner-only',
			);
			assert(listBackups().length === 0, '1: nothing is listed before publication');
			assert(
				readdirSync(backupDir).join(',') === '.staging',
				'1: no file in the backup directory yet',
			);
			return real.publish(stagedPath, finalName);
		},
	};
	try {
		const copy = performBackupCopy(dbPath, paused);
		const done = await postProcessBackup(
			copy.stagedPath,
			copy.filename,
			{ compress: true, encrypt: true },
			paused,
		);
		assert(
			probed && done.error === undefined,
			`1: publication ran after the pause, got ${String(done.error)}`,
		);
	} finally {
		paused.dispose();
	}
	assert(stagedLeft().length === 0, '1: the job folder is removed');
	for (const name of readdirSync(backupDir))
		if (name !== '.staging') rmSync(join(backupDir, name));
}

async function backupAndRestore(): Promise<void> {
	const backupNames = recordNames(backupDir);
	const backup = await createBackup();
	const seenInBackup = await backupNames.stop();
	assert(
		backup.success && ENCRYPTED_ARCHIVE.test(backup.backupPath?.split(/[\\/]/).at(-1) ?? ''),
		`2: ${String(backup.error)}`,
	);
	assert(
		onlyFinished(seenInBackup).length === 0,
		`2: only finished names appeared, got ${seenInBackup.join(',')}`,
	);
	assert(stagedLeft().length === 0, '2: staging is empty after the backup');

	const plain = join(backupDir, 'old.2026-01-01T00-00-00.backup.db');
	writeFileSync(plain, 'not an archive');
	assert(
		listBackups().every((b) => b.encrypted),
		'3: encryption on lists encrypted archives only',
	);
	getConfig().database.backup.encrypt = false;
	assert(
		listBackups().some((b) => b.filename.endsWith('.backup.db')),
		'3: encryption off lists the plaintext form',
	);
	getConfig().database.backup.encrypt = true;
	rmSync(plain);

	addUser('after');
	const archive = listBackups()[0]?.filename ?? '';
	const restoreNames = recordNames(backupDir);
	const restored = await restoreFromBackup(join(backupDir, archive));
	const seenInRestore = await restoreNames.stop();
	assert(restored.success, `4: restore succeeds, got ${String(restored.error)}`);
	assert(
		emails().join(',') === 'kept@example.com',
		`4: rows come back, got ${emails().join(',')}`,
	);
	assert(
		ENCRYPTED_ARCHIVE.test(restored.emergencyBackupPath ?? ''),
		`4: emergency is encrypted, got ${String(restored.emergencyBackupPath)}`,
	);
	assert(
		onlyFinished(seenInRestore).length === 0,
		`4: only finished names appeared, got ${seenInRestore.join(',')}`,
	);
	assert(stagedLeft().length === 0, '4: staging is empty after the restore');
	await checkEmergencyCopy(
		recoveryContext,
		restored.emergencyBackupPath ?? '',
		'after@example.com',
	);
}

async function failuresLeaveNothing(): Promise<void> {
	const before = readdirSync(backupDir).sort().join(',');
	const config = getConfig();
	config.database.url = `file:${join(tmp, 'missing.db')}`;
	const missing = await createBackup();
	config.database.url = `file:${dbPath}`;
	assert(
		!missing.success && stagedLeft().length === 0,
		'5: a missing source leaves nothing staged',
	);

	const real = openStagingArea();
	const broken: StagingArea = {
		...real,
		publish: () => {
			throw new Error('publication refused');
		},
	};
	try {
		const copy = performBackupCopy(dbPath, broken);
		const done = await postProcessBackup(
			copy.stagedPath,
			copy.filename,
			{ compress: true, encrypt: true },
			broken,
		);
		assert(
			done.error === 'publication refused',
			`5: the publication error surfaces, got ${String(done.error)}`,
		);
	} finally {
		broken.dispose();
	}
	assert(stagedLeft().length === 0, '5: a failed publication leaves nothing staged');

	const bad = join(backupDir, 'bad.2026-01-02T00-00-00.backup.db.gz.enc');
	writeFileSync(bad, 'x'.repeat(64));
	const failed = await restoreFromBackup(bad);
	assert(
		!failed.success && stagedLeft().length === 0,
		'5: a failed restore leaves nothing staged',
	);
	assert(emails().join(',') === 'kept@example.com', '5: a failed restore leaves the live rows');
	rmSync(bad);
	assert(
		readdirSync(backupDir).sort().join(',') === before,
		'5: no new file in the backup directory',
	);

	const outside = await restoreFromBackup(join(stagingRoot, 'x.backup.db'));
	assert(
		outside.error?.includes('staging folder') === true,
		`7: a staging path is refused, got ${String(outside.error)}`,
	);
}

async function rotation(): Promise<void> {
	const config = getConfig();
	config.security.backupEncryptionKey = KEY_B;
	config.security.backupEncryptionKeyPrevious = KEY_A;
	const names = recordNames(backupDir);
	const result = await reEncryptAllBackups();
	const seen = await names.stop();
	assert(
		result.processed >= 2 && result.failed === 0,
		`6: re-encrypted, got ${JSON.stringify(result)}`,
	);
	assert(
		onlyFinished(seen).length === 0,
		`6: no .plain or partial name appeared, got ${seen.join(',')}`,
	);
	assert(stagedLeft().length === 0, '6: staging is empty after rotation');
}

try {
	setup();
	await pausedBeforePublication();
	await backupAndRestore();
	await failuresLeaveNothing();
	await rotation();
	await linkRefusal(recoveryContext);
	await unkeepableRecovery(recoveryContext);
	await leftoverSweep(recoveryContext);
} catch (err) {
	failures.push(`unexpected: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
} finally {
	await closeDatabase();
	rmSync(tmp, { force: true, recursive: true });
}

if (failures.length > 0) {
	console.error(
		`backup staging: ${String(failures.length)} failure(s) of ${String(checks)} checks`,
	);
	for (const failure of failures) console.error(`  - ${failure}`);
	exit(1);
}
console.log(`backup staging: all ${String(checks)} checks passed`);
