import { getConfig } from '../../config/configLoader.ts';
import {
	AUDIT_LOG_ARCHIVE_INTERVAL_HOURS,
	BUSINESS_EVENTS_CLEANUP_INTERVAL_HOURS,
	DATABASE_VACUUM_INTERVAL_HOURS,
	HEALTH_CHECK_CLEANUP_INTERVAL_HOURS,
	HEALTH_CHECK_EXECUTION_INTERVAL_MINUTES,
	NOTIFICATIONS_CLEANUP_INTERVAL_HOURS,
	SOFT_DELETED_FILES_CLEANUP_INTERVAL_HOURS,
	SYSTEM_METRICS_CLEANUP_INTERVAL_HOURS,
} from '../../constants/scheduler.ts';
import {
	auditLogCleanupTask,
	businessEventsCleanupTask,
	healthCheckCleanupTask,
	notificationsCleanupTask,
	rateLimitCleanupTask,
	softDeletedFilesCleanupTask,
	systemMetricsCleanupTask,
	tokenCleanupTask,
} from './schedulerCleanupExecutor.ts';
import {
	databaseBackupTask,
	databaseIntegrityCheckTask,
	databaseVacuumTask,
} from './schedulerMaintenanceExecutor.ts';
import { healthCheckExecutionTask, metricsCollectionTask } from './schedulerMetricsExecutor.ts';
import { registerTask, type TaskDefinition } from './schedulerRegistry.ts';

/**
 * Build the list of task definitions to register.
 *
 * The Scheduled Tasks page shows `title` and `description` as they stand here, so both change with
 * the handler: somebody who can't read the code decides by them which task may be turned off.
 *
 * @returns Array of task definitions
 */
function getBuiltInTaskDefinitions(): TaskDefinition[] {
	const config = getConfig();
	const isSqlite = config.database.dialect === 'sqlite';

	return [
		{
			cronExpression: `${config.tokenCleanup.intervalHours}h`,
			description:
				'Deletes expired sessions and expired or used links for passwords and email changes. Nobody is signed out early.',
			enabled: config.tokenCleanup.enabled,
			handler: tokenCleanupTask,
			name: 'token-cleanup',
			title: 'Expired sign-in data',
		},
		{
			cronExpression: `${HEALTH_CHECK_CLEANUP_INTERVAL_HOURS}h`,
			description: 'Deletes old health results, resolved warnings and old task runs.',
			enabled: true,
			handler: healthCheckCleanupTask,
			name: 'health-check-cleanup',
			title: 'Old health results',
		},
		{
			cronExpression: `${HEALTH_CHECK_EXECUTION_INTERVAL_MINUTES}m`,
			description:
				'Runs the health checks that are turned on and warns of problems, as set under System Health.',
			enabled: true,
			handler: healthCheckExecutionTask,
			name: 'health-check-execution',
			title: 'Health checks',
		},
		{
			cronExpression: `${AUDIT_LOG_ARCHIVE_INTERVAL_HOURS}h`,
			description:
				'Deletes audit records older than the retention time. It makes no archive.',
			enabled: true,
			handler: auditLogCleanupTask,
			name: 'audit-log-archive',
			title: 'Audit log retention cleanup',
		},
		{
			cronExpression: `${SYSTEM_METRICS_CLEANUP_INTERVAL_HOURS}h`,
			description: 'Deletes old readings of processor, memory and page speed.',
			enabled: true,
			handler: systemMetricsCleanupTask,
			name: 'system-metrics-cleanup',
			title: 'Old performance data',
		},
		{
			cronExpression: `${BUSINESS_EVENTS_CLEANUP_INTERVAL_HOURS}h`,
			description: 'Deletes usage events older than the retention time.',
			enabled: true,
			handler: businessEventsCleanupTask,
			name: 'business-events-cleanup',
			title: 'Old usage data',
		},
		{
			cronExpression: `${NOTIFICATIONS_CLEANUP_INTERVAL_HOURS}h`,
			description:
				'Removes notifications that somebody deleted, after the retention time. Others stay.',
			enabled: true,
			handler: notificationsCleanupTask,
			name: 'notifications-cleanup',
			title: 'Dismissed notifications',
		},
		{
			cronExpression: `${SOFT_DELETED_FILES_CLEANUP_INTERVAL_HOURS}h`,
			description:
				'Removes deleted files for good after the retention time, and clears leftover local uploads.',
			enabled: true,
			handler: softDeletedFilesCleanupTask,
			name: 'soft-deleted-files-cleanup',
			title: 'Deleted files',
		},
		{
			cronExpression: '1m',
			description: 'Clears request counters that have run out.',
			enabled: true,
			handler: rateLimitCleanupTask,
			name: 'rate-limit-cleanup',
			title: 'Expired request counters',
		},
		{
			cronExpression: `${config.metrics.collectionIntervalMs}ms`,
			description: 'Measures processor, memory and connections, and refreshes the dashboard.',
			enabled: true,
			handler: metricsCollectionTask,
			name: 'metrics-collection',
			title: 'Performance readings',
		},
		{
			cronExpression: `${config.database.vacuum.intervalHours || DATABASE_VACUUM_INTERVAL_HOURS}h`,
			description: 'Gives unused space in the database file back to the disk.',
			enabled: isSqlite && config.database.vacuum.enabled,
			handler: databaseVacuumTask,
			name: 'database-vacuum',
			title: 'Database compaction',
		},
		{
			cronExpression: `${config.database.backup.intervalHours}h`,
			description:
				'Saves a copy of the database, and deletes copies older than the retention time. The newest three always stay.',
			enabled: isSqlite && config.database.backup.enabled,
			handler: databaseBackupTask,
			name: 'database-backup',
			title: 'Database backup',
		},
		{
			cronExpression: `${config.database.integrityCheck.intervalHours}h`,
			description: 'Looks for damage in the database and warns when it finds any.',
			enabled: isSqlite && config.database.integrityCheck.enabled,
			handler: databaseIntegrityCheckTask,
			name: 'database-integrity-check',
			title: 'Database check',
		},
	];
}

/** Register all built-in scheduled tasks. */
function registerBuiltInTasks(): void {
	for (const definition of getBuiltInTaskDefinitions()) {
		registerTask(definition);
	}
}

export { registerBuiltInTasks };
