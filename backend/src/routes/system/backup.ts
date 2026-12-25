import { Elysia, t } from 'elysia';
import { join } from 'node:path';

import { HTTP_STATUS } from '../../constants/httpStatus.ts';
import {
	badRequestExample,
	dataExample,
	FORBIDDEN_EXAMPLE,
	INTERNAL_ERROR_EXAMPLE,
	UNAUTHORIZED_EXAMPLE,
} from '../../constants/responseExamples.ts';
import { authPlugin } from '../../plugins/auth.ts';
import { requestIdPlugin } from '../../plugins/requestId.ts';
import {
	createBackup,
	getBackupDirectory,
	getBackupStatus,
	restoreFromBackup,
} from '../../services/backupService.ts';
import { dataResponse } from '../../utils/apiResponse.ts';
import { setCacheHeaders } from '../../utils/caching.ts';
import { internalError, SERVER_ERROR_CODES } from '../../utils/errorResponse.ts';

const RESTORE_FAILED_EXAMPLE = {
	content: {
		'application/json': {
			examples: {
				restoreFailed: {
					summary: 'The restore failed and the previous database is back',
					value: {
						code: SERVER_ERROR_CODES.SERVER_RESTORE_FAILED,
						error: 'Internal server error',
						message:
							'Restored database integrity check failed; the database was rolled ' +
							'back to how it was before the restore.',
					},
				},
			},
		},
	},
	description: 'The restore failed.',
};

const systemBackupRoutes = new Elysia({
	detail: { tags: ['System'] },
	prefix: '/system',
})
	.use(authPlugin)
	.use(requestIdPlugin)
	.get(
		'/backup/status',
		({ set }) => {
			// Backup status changes infrequently - medium cache (5 min)
			setCacheHeaders(set, 'MEDIUM');
			return dataResponse(getBackupStatus());
		},
		{
			detail: {
				description:
					'Returns current backup status including last backup time, backup ' +
					'size, and available backup files. Cached for 5 minutes. Requires ' +
					'SYSOP role.',
				responses: {
					'200': {
						content: {
							'application/json': {
								examples: {
									success: dataExample('Backup status with recent backups', {
										backupCount: 1,
										backups: [
											{
												compressed: true,
												encrypted: true,
												filename:
													'spernakit.2026-02-03T06-00-00.backup.db.gz.enc',
												sizeBytes: 2457600,
												timestamp: '2026-02-03T06:00:00.000Z',
											},
										],
										compress: true,
										enabled: true,
										encrypt: true,
										intervalHours: 24,
										lastBackup: {
											compressed: true,
											encrypted: true,
											error: null,
											sizeBytes: 2457600,
											success: true,
											timestamp: '2026-02-03T06:00:00.000Z',
										},
										retentionDays: 30,
										totalSizeBytes: 2457600,
									}),
								},
							},
						},
						description: 'Current backup status.',
					},
					'401': UNAUTHORIZED_EXAMPLE,
					'403': FORBIDDEN_EXAMPLE,
				},
				summary: 'Get database backup status (SYSOP only)',
			},
			requireRole: 'SYSOP',
		},
	)
	.post(
		'/backup/trigger',
		async ({ set }) => {
			const result = await createBackup();
			if (!result.success) {
				set.status = HTTP_STATUS.INTERNAL_SERVER_ERROR;
			}
			return dataResponse(result);
		},
		{
			detail: {
				description:
					'Triggers an immediate database backup. Returns { data: { success, ' +
					'path, size } } on success, or 500 if the backup fails. Backups are ' +
					'stored in the configured backup directory. Requires SYSOP role.',
				responses: {
					'200': {
						content: {
							'application/json': {
								examples: {
									success: dataExample('Backup completed', {
										path: 'data/backups/backup-2026-02-03T12-30-00.db',
										size: 2457600,
										success: true,
									}),
								},
							},
						},
						description: 'Backup created successfully.',
					},
					'401': UNAUTHORIZED_EXAMPLE,
					'403': FORBIDDEN_EXAMPLE,
					'500': INTERNAL_ERROR_EXAMPLE,
				},
				summary: 'Trigger manual database backup (SYSOP only)',
			},
			requireRole: 'SYSOP',
		},
	)
	.post(
		'/backup/restore',
		async ({ body, requestId, set }) => {
			const fullPath = join(getBackupDirectory(), body.backupPath);
			const result = await restoreFromBackup(fullPath);
			if (!result.success) {
				set.status = HTTP_STATUS.INTERNAL_SERVER_ERROR;
				return internalError(
					SERVER_ERROR_CODES.SERVER_RESTORE_FAILED,
					requestId,
					result.error ?? undefined,
				);
			}
			return dataResponse(result);
		},
		{
			body: t.Object({
				backupPath: t.String({ minLength: 1, pattern: '^[a-zA-Z0-9._-]+$' }),
			}),
			detail: {
				description:
					'Restores the database from a specified backup file. This is a ' +
					'destructive operation that replaces the current database. If the ' +
					'restore fails, returns 500 SERVER_RESTORE_FAILED with a message that ' +
					'says why and whether the previous database is back. The backupPath ' +
					'is the file name of a backup in the backup directory. Requires ' +
					'SYSOP role (highest privilege level).',
				responses: {
					'200': {
						content: {
							'application/json': {
								examples: {
									success: dataExample('Restore completed', {
										success: true,
									}),
								},
							},
						},
						description: 'Database restored successfully.',
					},
					'400': badRequestExample('backupPath must not be empty', 'VALIDATION_FAILED'),
					'401': UNAUTHORIZED_EXAMPLE,
					'403': FORBIDDEN_EXAMPLE,
					'500': RESTORE_FAILED_EXAMPLE,
				},
				summary: 'Restore database from backup (SYSOP only)',
			},
			requireRole: 'SYSOP',
		},
	);

export { systemBackupRoutes };
