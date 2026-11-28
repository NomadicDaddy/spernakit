import { type Database } from 'bun:sqlite';
import { randomUUID } from 'node:crypto';
import { copyFileSync, existsSync, renameSync, rmSync, unlinkSync } from 'node:fs';

const PRE_MIGRATE_BACKUP_SUFFIX = '.pre-migrate.bak';

/**
 * Create a WAL-safe pre-migration snapshot on the migration connection.
 * A plain file copy of a live WAL database misses un-checkpointed pages, so
 * checkpoint first and use VACUUM INTO for a consistent single-file snapshot
 * (same approach as the CLI migration runner).
 *
 * The snapshot is written beside the backup under a name only this run uses
 * (`<backup>.<pid>-<uuid>.tmp`) and renamed over the backup only once it is complete, so a failed
 * snapshot leaves the previous backup exactly as it was, and two overlapping startups never
 * publish each other's work. This run's pending file is removed on failure. Any failure throws
 * with the destination path; the caller must not migrate without a backup.
 *
 * @param db - The migration connection
 * @param dbPath - The database file being migrated
 * @returns The path of the new backup
 * @throws Error naming the destination if the snapshot cannot be written or published
 */
function createPreMigrationBackup(db: Database, dbPath: string): string {
	const backupPath = dbPath + PRE_MIGRATE_BACKUP_SUFFIX;
	const pendingPath = `${backupPath}.${String(process.pid)}-${randomUUID()}.tmp`;
	try {
		db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
		// Finalized here, not left to the garbage collector: bun:sqlite's close() defers the real
		// close while a prepared statement is alive, so an unfinalized one kept this connection, and
		// the database files with it, open after runAutoMigrations closed it.
		const vacuum = db.prepare('VACUUM INTO ?');
		try {
			vacuum.run(pendingPath);
		} finally {
			vacuum.finalize();
		}
		renameSync(pendingPath, backupPath);
	} catch (err) {
		rmSync(pendingPath, { force: true });
		throw new Error(
			`Pre-migration backup to ${backupPath} failed: ${err instanceof Error ? err.message : String(err)}`,
			{ cause: err },
		);
	}
	return backupPath;
}

function restoreFromBackup(dbPath: string, backupPath: string): void {
	// Remove stale WAL/SHM sidecars so the restored file is not paired with them
	for (const suffix of ['-wal', '-shm']) {
		const sidecarPath = dbPath + suffix;
		if (existsSync(sidecarPath)) {
			unlinkSync(sidecarPath);
		}
	}
	copyFileSync(backupPath, dbPath);
}

function removePreMigrationBackup(backupPath: string): void {
	try {
		if (existsSync(backupPath)) {
			unlinkSync(backupPath);
		}
	} catch {
		// Non-critical — don't fail startup over backup cleanup
	}
}

export {
	createPreMigrationBackup,
	PRE_MIGRATE_BACKUP_SUFFIX,
	removePreMigrationBackup,
	restoreFromBackup,
};
