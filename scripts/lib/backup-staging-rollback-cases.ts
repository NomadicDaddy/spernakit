/**
 * What a restore says about its rollback, for test-backup-staging.
 * 25. When the restored database fails its integrity check and the rollback works, the live rows are
 *     back and the error says so, after the failure that caused it.
 * 26. When the rollback fails too, the error says that and names the recovery archive, and nothing
 *     in the error or the log says the database was rolled back.
 * 27. After a restore the database admin lists the restored tables at once, not the ones it listed
 *     before: a table the restore removed would make the whole list fail.
 *
 * The integrity check of the live file is made to fail by answering its PRAGMA; the check of the
 * staged copy before the swap runs for real.
 */
import { Database } from 'bun:sqlite';
import { existsSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

import type { RestoreResult } from '../../backend/src/services/backup/backupRestoreHelpers.ts';
import type { RecoveryContext } from './backup-staging-recovery-cases.ts';

import { closeDatabase, getDb, initializeDatabase } from '../../backend/src/db/index.ts';
import { restoreFromBackup } from '../../backend/src/services/backup/backupCore.ts';
import {
	listTables,
	validateTableName,
} from '../../backend/src/services/database-admin/schemaIntrospection.ts';
import { logger } from '../../backend/src/utils/logger.ts';

const CHECK_FAILED = 'Restored database integrity check failed';

/**
 * Restore `archive` while the live file's integrity check reads as corrupt.
 * @param ctx
 * @param ctx.dbPath - The live database file, whose check is the one that fails
 * @param archive - The archive to restore
 * @param onCheck - Runs at that check, which is after the swap and before the rollback
 * @returns The restore's result and everything it logged
 */
async function restoreFailingCheck(
	ctx: { dbPath: string },
	archive: string,
	onCheck: () => void,
): Promise<{ log: string; result: RestoreResult }> {
	const { error, info } = logger;
	const original = Object.getOwnPropertyDescriptor(Database.prototype, 'query');
	if (!original) throw new Error('bun:sqlite has no Database.prototype.query to answer for');
	const query = original.value as (this: Database, sql: string) => unknown;
	const logged: string[] = [];
	const record = (...args: unknown[]): void => void logged.push(JSON.stringify(args));
	logger.error = record;
	logger.info = record;
	const failLiveCheck = function (this: Database, sql: string): unknown {
		if (sql !== 'PRAGMA integrity_check' || this.filename !== ctx.dbPath) {
			return query.call(this, sql);
		}
		onCheck();
		return query.call(this, "SELECT 'page 1 is broken' AS integrity_check");
	};
	Object.defineProperty(Database.prototype, 'query', { ...original, value: failLiveCheck });
	try {
		const result = await restoreFromBackup(archive);
		return { log: logged.join('\n'), result };
	} finally {
		Object.defineProperty(Database.prototype, 'query', original);
		logger.error = error;
		logger.info = info;
	}
}

/** 27. The table list follows a restore. */
export async function tablesAfterRestore(ctx: RecoveryContext, archive: string): Promise<void> {
	const added = 'added_after_backup';
	getDb().run(`CREATE TABLE ${added} (id integer PRIMARY KEY)`);
	ctx.assert(
		listTables().some(({ tableName }) => tableName === added),
		'27: control: the new table is listed before the restore',
	);
	const { success } = await restoreFromBackup(archive);
	ctx.assert(success, '27: the restore succeeds');
	let listed: string[] = [];
	try {
		listed = listTables().map(({ tableName }) => tableName);
	} catch (err) {
		ctx.assert(false, `27: the tables are listed after a restore, got ${String(err)}`);
	}
	ctx.assert(listed.includes('users') && !listed.includes(added), '27: the restored tables only');
	ctx.assert(!validateTableName(added), '27: the table that is gone is refused');
}

export async function rollbackWording(
	ctx: { dbPath: string } & RecoveryContext,
	archive: string,
): Promise<void> {
	ctx.addUser('rollback');
	const worked = await restoreFailingCheck(ctx, archive, () => {});
	const said = worked.result.error ?? '';
	ctx.assert(
		!worked.result.success && said.startsWith(CHECK_FAILED) && said.includes('was rolled back'),
		`25: the error gives the failure and the rollback, got ${said}`,
	);
	ctx.assert(ctx.emails().includes('rollback@example.com'), '25: the live rows are back');

	const removeStagedCopies = (): void => {
		for (const job of readdirSync(ctx.stagingRoot)) {
			for (const name of readdirSync(join(ctx.stagingRoot, job))) {
				rmSync(join(ctx.stagingRoot, job, name));
			}
		}
	};
	const failed = await restoreFailingCheck(ctx, archive, removeStagedCopies);
	const error = failed.result.error ?? '';
	const recovery = failed.result.emergencyBackupPath ?? '';
	ctx.assert(
		error.startsWith(CHECK_FAILED) && error.includes('rollback also failed'),
		`26: the error gives both failures, got ${error}`,
	);
	ctx.assert(
		recovery !== '' && error.includes(recovery) && existsSync(join(ctx.backupDir, recovery)),
		`26: the error names a recovery archive that exists, got ${error}`,
	);
	ctx.assert(
		!/rolled ?back/i.test(error) && !/rolled ?back/i.test(failed.log),
		`26: nothing says it was rolled back, got ${error}\n${failed.log}`,
	);

	// The failed rollback left the database closed. Open it again for the cases that follow.
	await closeDatabase();
	initializeDatabase(ctx.dbPath);
}
