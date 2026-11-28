#!/usr/bin/env bun
/**
 * Regression test for audit-data-architecture-1795846054-failed-backups-and-vacuum-runs-appear-
 * successful-in-task-history: a scheduled backup or vacuum that does not succeed is recorded as a
 * failed run with an error, never as completed.
 *
 * The real scheduler path, against a migrated temporary database: the two maintenance handlers are
 * registered, triggered through triggerTask (the manual-trigger path the Scheduler page uses), and
 * both the returned response and the persisted scheduled_task_executions row are checked.
 * 1. A backup that reports failure (backups disabled in config) returns status failed with an error
 *    naming the backup's own reason, and its execution row is failed with that error.
 * 2. A successful backup returns completed with no error, and its row is completed with the usual
 *    result fields (success true, a backupPath, sizeMB, timestamp).
 * 3. A vacuum that reports failure (VACUUM refused inside an open transaction) returns failed with
 *    an error, and its row is failed.
 * 4. A successful vacuum returns completed, and its row keeps freedMB and success true.
 *
 * The config is built in a temporary directory from defaults.json alone, never from the checkout's
 * config/ or the app's environment variables, so the step reads nothing outside its cache inputs.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { exit } from 'node:process';

import { getConfig, initializeConfig } from '../backend/src/config/configLoader.ts';
import { getAppSlug, loadDefaults } from '../backend/src/config/configUtils.ts';
import { runAutoMigrations } from '../backend/src/db/autoMigrate.ts';
// The db module re-exports eq for gate scripts, which resolve dependencies from the root
// manifest, which does not carry drizzle-orm.
import { closeDatabase, eq, getDb, initializeDatabase } from '../backend/src/db/index.ts';
import { scheduledTaskExecutions } from '../backend/src/db/schema/scheduledTasks.ts';
import { getRawClient } from '../backend/src/services/database-admin/rawClient.ts';
import { triggerTask } from '../backend/src/services/scheduler/schedulerExecutor.ts';
import {
	databaseBackupTask,
	databaseVacuumTask,
} from '../backend/src/services/scheduler/schedulerMaintenanceExecutor.ts';
import { registerTask } from '../backend/src/services/scheduler/schedulerRegistry.ts';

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
	const failed = await triggerTask('database-backup');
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
	const done = await triggerTask('database-backup');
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
		const failed = await triggerTask('database-vacuum');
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

	const done = await triggerTask('database-vacuum');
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
		enabled: true,
		handler: databaseBackupTask,
		name: 'database-backup',
	});
	registerTask({
		cronExpression: '24h',
		enabled: true,
		handler: databaseVacuumTask,
		name: 'database-vacuum',
	});
	await backupCases();
	await vacuumCases();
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
