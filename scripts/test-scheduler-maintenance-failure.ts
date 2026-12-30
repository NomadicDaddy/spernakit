#!/usr/bin/env bun
/**
 * Regression test for audit-data-architecture-1795846054-failed-backups-and-vacuum-runs-appear-
 * successful-in-task-history and audit-deployment-1795858701-failed-sqlite-maintenance-runs-appear-
 * completed-in-the-scheduler: a scheduled backup or vacuum that does not succeed, and an integrity
 * check that finds damage, are recorded as a failed run with an error, never as completed.
 *
 * The real scheduler path, against a migrated temporary database: the three maintenance handlers are
 * registered, triggered through triggerTask (the manual-trigger path the Scheduler page uses), and
 * both the returned response and the persisted scheduled_task_executions row are checked.
 * 1. A backup that reports failure (backups disabled in config) returns status failed with an error
 *    naming the backup's own reason, and its execution row is failed with that error.
 * 2. A successful backup returns completed with no error, and its row is completed with the usual
 *    result fields (success true, a backupPath, sizeMB, timestamp).
 * 3. A vacuum that reports failure (VACUUM refused inside an open transaction) returns failed with
 *    an error, and its row is failed.
 * 4. A successful vacuum returns completed, and its row keeps freedMB and success true.
 * 5. An integrity check of a sound database returns completed, and its row says healthy.
 * 6. One that finds damage returns failed with what it found, and its row is failed. Its metric and
 *    its alert to administrators are still written.
 *
 * The config is built in a temporary directory from defaults.json alone, never from the checkout's
 * config/ or the app's environment variables, so the step reads nothing outside its cache inputs.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { exit } from 'node:process';

import { getConfig, initializeConfig } from '../backend/src/config/configLoader.ts';
import { getAppSlug, loadDefaults } from '../backend/src/config/configUtils.ts';
import { runAutoMigrations } from '../backend/src/db/autoMigrate.ts';
// The db module re-exports eq for gate scripts, which resolve dependencies from the root
// manifest, which does not carry drizzle-orm.
import { closeDatabase, eq, getDb, initializeDatabase } from '../backend/src/db/index.ts';
import { notifications } from '../backend/src/db/schema/notifications.ts';
import { scheduledTaskExecutions } from '../backend/src/db/schema/scheduledTasks.ts';
import { systemMetrics } from '../backend/src/db/schema/systemMetrics.ts';
import { seedUsersIfEmpty } from '../backend/src/db/seed/users.ts';
import { getRawClient } from '../backend/src/services/database-admin/rawClient.ts';
import { triggerTask } from '../backend/src/services/scheduler/schedulerExecutor.ts';
import {
	databaseBackupTask,
	databaseIntegrityCheckTask,
	databaseVacuumTask,
} from '../backend/src/services/scheduler/schedulerMaintenanceExecutor.ts';
import { registerTask } from '../backend/src/services/scheduler/schedulerRegistry.ts';
import { getSeedUsersWithPasswords } from '../backend/src/utils/auth/passwordGenerator.ts';

/** Who starts the tasks: the first of the seeded accounts. */
const ADMIN = { userId: 1 };

const failures: string[] = [];
let checks = 0;
function assert(condition: boolean, message: string): void {
	checks += 1;
	if (!condition) failures.push(message);
}

const tmp = mkdtempSync(join(tmpdir(), 'spernakit-scheduler-maintenance-'));
const dbPath = join(tmp, 'app.db');

interface Row {
	error: null | string;
	id: number;
	result: unknown;
	status: string;
}
/** The newest persisted execution row for a task. */
function latest(taskName: string): Row | undefined {
	const rows: Row[] = getDb()
		.select({
			error: scheduledTaskExecutions.error,
			id: scheduledTaskExecutions.id,
			result: scheduledTaskExecutions.result,
			status: scheduledTaskExecutions.status,
		})
		.from(scheduledTaskExecutions)
		.where(eq(scheduledTaskExecutions.taskName, taskName))
		.all();
	return rows.reduce<Row | undefined>(
		(top, row) => (top && top.id > row.id ? top : row),
		undefined,
	);
}
const field = (result: unknown, key: string): unknown =>
	result !== null && typeof result === 'object'
		? (result as Record<string, unknown>)[key]
		: undefined;

async function backupCases(): Promise<void> {
	const backup = getConfig().database.backup;
	backup.enabled = false;
	const failed = await triggerTask('database-backup', ADMIN);
	assert(failed.status === 'failed', `1: a failed backup returns failed, got ${failed.status}`);
	assert(
		failed.error?.startsWith('Database backup failed: Backup is disabled') === true,
		`1: the error names the backup's reason, got ${String(failed.error)}`,
	);
	const failedRow = latest('database-backup');
	assert(
		failedRow?.status === 'failed' && Boolean(failedRow.error),
		'1: its row is failed with an error',
	);

	backup.enabled = true;
	const done = await triggerTask('database-backup', ADMIN);
	assert(
		done.status === 'completed' && done.error === null,
		`2: a backup that works completes, got ${done.status} ${String(done.error)}`,
	);
	const doneRow = latest('database-backup');
	assert(doneRow?.status === 'completed' && doneRow.error === null, '2: its row is completed');
	assert(
		field(doneRow?.result, 'success') === true &&
			typeof field(doneRow?.result, 'backupPath') === 'string' &&
			typeof field(doneRow?.result, 'sizeMB') === 'string' &&
			typeof field(doneRow?.result, 'timestamp') === 'string',
		`2: its result keeps the usual fields, got ${JSON.stringify(doneRow?.result)}`,
	);
}

async function vacuumCases(): Promise<void> {
	const raw = getRawClient();
	raw.run('BEGIN');
	try {
		const failed = await triggerTask('database-vacuum', ADMIN);
		assert(
			failed.status === 'failed',
			`3: a failed vacuum returns failed, got ${failed.status}`,
		);
		assert(
			failed.error?.startsWith('Database vacuum failed') === true,
			`3: the error says the vacuum failed, got ${String(failed.error)}`,
		);
		const failedRow = latest('database-vacuum');
		assert(
			failedRow?.status === 'failed' && Boolean(failedRow.error),
			'3: its row is failed with an error',
		);
	} finally {
		raw.run('ROLLBACK');
	}

	const done = await triggerTask('database-vacuum', ADMIN);
	assert(
		done.status === 'completed' && done.error === null,
		`4: a vacuum that works completes, got ${done.status} ${String(done.error)}`,
	);
	const doneRow = latest('database-vacuum');
	assert(
		doneRow?.status === 'completed' &&
			field(doneRow.result, 'success') === true &&
			typeof field(doneRow.result, 'freedMB') === 'string',
		`4: its row is completed with its result, got ${JSON.stringify(doneRow?.result)}`,
	);
}

/** What the integrity checks measured, oldest first: 1 is healthy, 0 is damaged. */
const integrityMetrics = (): (null | number)[] =>
	getDb()
		.select()
		.from(systemMetrics)
		.all()
		.filter((row) => row.metricType === 'database_integrity')
		.map((row) => row.value);

/** A copy of the database with the middle of it overwritten; the app's own stays sound. */
function damagedCopy(): string {
	getRawClient().run('PRAGMA wal_checkpoint(TRUNCATE)');
	const bytes = readFileSync(dbPath);
	bytes.fill(0xa5, Math.floor(bytes.length / 2), Math.floor(bytes.length / 2) + 16_384);
	const path = join(tmp, 'damaged.db');
	writeFileSync(path, bytes);
	return path;
}

async function integrityCases(): Promise<void> {
	const sound = await triggerTask('database-integrity-check', ADMIN);
	assert(
		sound.status === 'completed' && sound.error === null,
		`5: a sound database completes, got ${sound.status} ${String(sound.error)}`,
	);
	assert(
		field(latest('database-integrity-check')?.result, 'healthy') === true,
		'5: its row says healthy',
	);

	getConfig().database.url = `file:${damagedCopy()}`;
	const damaged = await triggerTask('database-integrity-check', ADMIN);
	assert(damaged.status === 'failed', `6: damage returns failed, got ${damaged.status}`);
	assert(
		damaged.error?.startsWith('Database integrity check failed: ') === true,
		`6: the error says what was found, got ${String(damaged.error)}`,
	);
	const row = latest('database-integrity-check');
	assert(
		row?.status === 'failed' && row.error === damaged.error,
		'6: its row is failed with that error',
	);
	assert(
		integrityMetrics().join() === '1,0',
		`6: both metrics, got ${integrityMetrics().join()}`,
	);
	const alerts = getDb().select().from(notifications).all();
	assert(
		alerts.some((alert) => alert.title === 'Database Integrity Alert'),
		'6: administrators still get the alert',
	);
}

/**
 * A throwaway config from defaults.json alone, with the app's environment overrides dropped, so
 * the checkout's config, secrets and backup options can neither be read nor change the result
 * behind the step's cache key. Every setting the backup reads is then set here.
 */
function isolatedConfig(): void {
	const envPrefix = `${getAppSlug(loadDefaults()).toUpperCase().replace(/-/g, '_')}_`;
	for (const name of Object.keys(process.env)) {
		if (name.toUpperCase().startsWith(envPrefix)) delete process.env[name];
	}
	initializeConfig(join(tmp, 'config'));
	const config = getConfig();
	config.database.url = `file:${dbPath}`;
	const backup = config.database.backup;
	backup.compress = false;
	backup.enabled = true;
	backup.encrypt = true;
	backup.location = join(tmp, 'backups');
	backup.retentionDays = 30;
	// A fixed test key for the encrypted archive; never a real one.
	config.security.backupEncryptionKey = 'c3'.repeat(32);
}

try {
	isolatedConfig();
	runAutoMigrations(dbPath, resolve(import.meta.dir, '..', 'backend', 'drizzle'));
	initializeDatabase(dbPath);
	registerTask({
		cronExpression: '24h',
		description: 'A task of this test.',
		enabled: true,
		handler: databaseBackupTask,
		name: 'database-backup',
		title: 'database-backup',
	});
	registerTask({
		cronExpression: '24h',
		description: 'A task of this test.',
		enabled: true,
		handler: databaseVacuumTask,
		name: 'database-vacuum',
		title: 'database-vacuum',
	});
	registerTask({
		cronExpression: '24h',
		description: 'A task of this test.',
		enabled: true,
		handler: databaseIntegrityCheckTask,
		name: 'database-integrity-check',
		title: 'database-integrity-check',
	});
	await seedUsersIfEmpty(getDb(), getSeedUsersWithPasswords(false), 4);
	await backupCases();
	await vacuumCases();
	await integrityCases();
} catch (err) {
	failures.push(`unexpected: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
} finally {
	await closeDatabase();
	rmSync(tmp, { force: true, recursive: true });
}

if (failures.length > 0) {
	console.error(
		`scheduler maintenance failure: ${String(failures.length)} failure(s) of ${String(checks)} checks`,
	);
	for (const failure of failures) console.error(`  - ${failure}`);
	exit(1);
}
console.log(`scheduler maintenance failure: all ${String(checks)} checks passed`);
