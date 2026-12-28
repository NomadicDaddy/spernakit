/**
 * Startup-lock cases for test-migration-runner-safety: the real runAutoMigrations while a lock lies
 * beside the database.
 * 19. While another process holds the startup-migration lock, startup refuses naming the holder's
 *     pid and changes nothing; once it releases, the next startup migrates and leaves no lock
 *     (Roger #70047).
 * 20. A lock left by a run that stopped hard is never removed. The refusal says that its process no
 *     longer runs and which backups lie beside the database, or that there is none; once a person
 *     deletes the lock, startup proceeds.
 * 20b. A lock whose text can't be read as one keeps the general refusal.
 */
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { buildOsChildEnv } from '../../backend/src/config/configSecrets.ts';
import { runAutoMigrations } from '../../backend/src/db/migrate/runner.ts';
import { ADD_SQL, BASE_SQL, errorMessage, writeMigrations } from './migration-safety-fixtures.ts';
import { appliedRows, baseDatabase, hasNameColumn } from './migration-startup-cases.ts';

type Assert = (condition: boolean, message: string) => void;

/** A number no process has: the highest one a signed 32-bit value holds. */
const ABSENT_PID = 2_147_483_647;

const LOCK_MODULE = resolve(import.meta.dir, '../../backend/src/db/migrate/lock.ts').replaceAll(
	'\\',
	'/',
);

/** Wait up to `ms` for `ready()`, polling every 25 ms; false if it never became true. */
function waitFor(ready: () => boolean, ms: number): boolean {
	const until = Date.now() + ms;
	while (!ready()) {
		if (Date.now() > until) return false;
		Bun.sleepSync(25);
	}
	return true;
}

function heldLockCase(assert: Assert): void {
	// 19. A second, real process holds the lock.
	const held = baseDatabase('startup-lock-held');
	const next = writeMigrations(held.root, { '0000_base': BASE_SQL, '0001_add': ADD_SQL });
	const script = join(held.root, 'hold-lock.ts');
	const heldMarker = join(held.root, 'held');
	const releaseMarker = join(held.root, 'release');
	writeFileSync(
		script,
		[
			"import { existsSync, writeFileSync } from 'node:fs';",
			`import { acquireMigrationLock } from ${JSON.stringify(LOCK_MODULE)};`,
			'const [db, heldPath, releasePath] = process.argv.slice(2);',
			'const lock = acquireMigrationLock(db);',
			'writeFileSync(heldPath, String(process.pid));',
			'const until = Date.now() + 20_000;',
			'while (!existsSync(releasePath) && Date.now() < until) Bun.sleepSync(25);',
			'lock.release();',
		].join('\n'),
	);
	Bun.spawn(['bun', script, held.db, heldMarker, releaseMarker], {
		// The holder needs only the OS variables, never the parent's whole environment.
		env: buildOsChildEnv(),
		stderr: 'ignore',
		stdout: 'ignore',
	});
	const started = waitFor(() => existsSync(heldMarker), 15_000);
	assert(started, '19: the holding process took the lock');
	const childPid = started ? readFileSync(heldMarker, 'utf8') : '?';
	const heldError = errorMessage(() => runAutoMigrations(next.database, next.migrationsDir));
	assert(
		heldError?.includes('Another startup is migrating') === true &&
			heldError.includes(`pid ${childPid}`),
		`19: a held lock should refuse naming the holder, got ${String(heldError)}`,
	);
	assert(
		!hasNameColumn(held.db) && appliedRows(held.db) === 1,
		'19: nothing changed while the lock was held',
	);
	writeFileSync(releaseMarker, '');
	assert(
		waitFor(() => !existsSync(`${held.db}.migrate.lock`), 15_000),
		'19: the holder released its lock',
	);
	const afterError = errorMessage(() => runAutoMigrations(next.database, next.migrationsDir));
	assert(
		afterError === null && hasNameColumn(held.db),
		`19: after release the migration applies, got ${String(afterError)}`,
	);
	assert(!existsSync(`${held.db}.migrate.lock`), '19: a finished startup leaves no lock');
}

/** Start on a database whose lock holds `text`, and return the refusal. */
function refusalWithLock(assert: Assert, label: string, text: string, backups: string[]): string {
	const left = baseDatabase(label);
	const next = writeMigrations(left.root, { '0000_base': BASE_SQL, '0001_add': ADD_SQL });
	const lock = `${left.db}.migrate.lock`;
	const start = () => errorMessage(() => runAutoMigrations(next.database, next.migrationsDir));
	writeFileSync(lock, text);
	for (const name of backups) writeFileSync(`${left.db}${name}`, 'a copy');
	const refusal = start();
	assert(
		refusal?.includes(lock) === true,
		`${label}: the refusal names the lock, got ${refusal}`,
	);
	assert(
		existsSync(lock) && !hasNameColumn(left.db),
		`${label}: the lock stays and nothing changed`,
	);
	rmSync(lock);
	const cleared = start();
	assert(
		cleared === null && hasNameColumn(left.db),
		`${label}: once the lock is removed, startup proceeds, got ${String(cleared)}`,
	);
	return refusal ?? '';
}

function leftLockCases(assert: Assert): void {
	const text = `pid ${String(ABSENT_PID)} since 2026-11-27T00:00:00.000Z`;
	const bare = refusalWithLock(assert, '20-no-backup', text, []);
	for (const part of [
		String(ABSENT_PID),
		'2026-11-27T00:00:00.000Z',
		'No other process with that number runs here now',
		'There is no pre-migration backup beside the database',
		"check the database's integrity",
	]) {
		assert(bare.includes(part), `20: the refusal should say "${part}", got ${bare}`);
	}

	const backups = ['.pre-migrate.bak', '.pre-migrate-2026-11-26T10-00-00-000Z.bak'];
	const unfinished = '.pre-migrate.bak.1-a.tmp';
	const listed = refusalWithLock(assert, '20-backups', text, [...backups, unfinished]);
	for (const name of backups) {
		assert(listed.includes(name), `20: the refusal should name ${name}, got ${listed}`);
	}
	assert(!listed.includes(unfinished), '20: an unfinished copy is not called a backup');

	// 20b. Nothing is known about this holder, so nothing is claimed.
	const odd = refusalWithLock(assert, '20b-unreadable', 'someone', []);
	assert(
		odd.includes('held by someone') && !odd.includes('runs here now'),
		`20b: an unknown holder keeps the general refusal, got ${odd}`,
	);
}

export function startupLockCases(assert: Assert): void {
	heldLockCase(assert);
	leftLockCases(assert);
}
