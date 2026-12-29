/**
 * list-failure-pages.ts
 *
 * The template's pages with lists, for `list-failure-cases.ts`.
 */
/** A page with lists: where it is, what it says is missing, and what it says when that is empty. */
interface ListPage {
	empty: string[];
	missing: string[];
	name: string;
	path: string;
	props?: Record<string, unknown>;
}

export const PAGES: ListPage[] = [
	{
		empty: ['No users yet'],
		missing: ['the users'],
		name: 'UsersTab',
		path: 'settings/users/UsersTab.tsx',
	},
	{
		empty: ['No audit entries yet'],
		missing: ['the audit log'],
		name: 'AuditLogsTab',
		path: 'settings/audit/AuditLogsTab.tsx',
	},
	{
		empty: ['No backups yet', 'Never'],
		missing: ['the backups'],
		name: 'BackupTab',
		path: 'settings/backup/BackupTab.tsx',
	},
	{
		empty: ['No submissions yet'],
		missing: ['the submissions'],
		name: 'BugsTab',
		path: 'settings/bugs/BugsTab.tsx',
	},
	{
		empty: ['No scheduled tasks'],
		missing: ['the scheduled tasks'],
		name: 'ScheduledTasksTab',
		path: 'settings/scheduler/ScheduledTasksTab.tsx',
	},
	{
		empty: ['No files uploaded yet'],
		missing: ['the files'],
		name: 'FilesPage',
		path: 'files/FilesPage.tsx',
	},
	{
		empty: ['No workspaces found'],
		missing: ['the workspaces'],
		name: 'WorkspaceManagementPage',
		path: 'workspaces/WorkspaceManagementPage.tsx',
	},
	{
		empty: ['No custom dashboards yet'],
		missing: ['the dashboards'],
		name: 'DashboardListPage',
		path: 'dashboards/DashboardListPage.tsx',
	},
	{
		empty: ['No API keys yet'],
		missing: ['your API keys'],
		name: 'ApiKeysTab',
		path: 'profile/ApiKeysTab.tsx',
	},
	{
		empty: ['You are all caught up'],
		missing: ['your notifications'],
		name: 'NotificationsPage',
		path: 'notifications/NotificationsPage.tsx',
	},
	{
		empty: [
			'No active alerts',
			'No timeline data',
			'No health check history',
			'No Web Vitals data yet',
		],
		missing: ['the alerts', 'the timeline', 'the check history', 'the Web Vitals'],
		name: 'SystemHealthTab',
		path: 'settings/health/SystemHealthTab.tsx',
	},
	{
		empty: ['No tables found', 'Tables (0)'],
		missing: ['the tables'],
		name: 'SchemaExplorerPanel',
		path: 'settings/database/SchemaExplorerPanel.tsx',
	},
	{
		empty: [],
		missing: ['the diagram'],
		name: 'ErdPanel',
		path: 'settings/database/ErdPanel.tsx',
	},
	{
		empty: ['No data'],
		missing: ['the rows'],
		name: 'DataViewerPanel',
		path: 'settings/database/DataViewerPanel.tsx',
		props: { tableName: 'users' },
	},
];
