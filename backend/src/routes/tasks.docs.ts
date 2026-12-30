import {
	conflictExample,
	dataExample,
	FORBIDDEN_EXAMPLE,
	notFoundExample,
	UNAUTHORIZED_EXAMPLE,
} from '../constants/responseExamples.ts';

const listTasksDocs = {
	description:
		'Returns all registered scheduled tasks with their configuration. Each task ' +
		'includes its name, a title and a description in plain words, its interval ' +
		'(cronExpression), enabled status and last run. ' +
		'`audit-log-archive` deletes audit records older than retention.auditLogsDays ' +
		'(0 keeps them all) and creates no archive. Requires ADMIN role or higher.',
	responses: {
		'200': {
			content: {
				'application/json': {
					examples: {
						success: dataExample('Registered scheduled tasks', [
							{
								cronExpression: '24h',
								description:
									'Deletes audit records older than the retention time. It makes no archive.',
								enabled: true,
								lastExecution: {
									completedAt: '2026-01-15T02:00:01.000Z',
									durationMs: 842,
									error: null,
									startedAt: '2026-01-15T02:00:00.000Z',
									status: 'completed',
								},
								name: 'audit-log-archive',
								title: 'Audit log retention cleanup',
							},
							{
								cronExpression: '6h',
								description:
									'Deletes expired sessions and expired or used links for passwords and email changes. Nobody is signed out early.',
								enabled: false,
								lastExecution: null,
								name: 'token-cleanup',
								title: 'Expired sign-in data',
							},
						]),
					},
				},
			},
			description: 'List of registered tasks.',
		},
		'401': UNAUTHORIZED_EXAMPLE,
		'403': FORBIDDEN_EXAMPLE,
	},
	summary: 'List all registered tasks (ADMIN+)',
};

const taskHistoryDocs = {
	description:
		'Returns the 20 most recent runs of a task by its name, newest first. Each run has its ' +
		'start and end time, duration, status (pending, running, completed or failed) and any ' +
		'error message. Requires ADMIN role or higher.',
	responses: {
		'200': {
			content: {
				'application/json': {
					examples: {
						success: dataExample('Health check task history', [
							{
								completedAt: '2026-01-15T10:25:01.000Z',
								createdAt: '2026-01-15T10:25:00.000Z',
								durationMs: 1023,
								error: null,
								id: 412,
								startedAt: '2026-01-15T10:25:00.000Z',
								status: 'completed',
								taskName: 'health-check-execution',
							},
							{
								completedAt: '2026-01-15T10:20:05.000Z',
								createdAt: '2026-01-15T10:20:00.000Z',
								durationMs: 5012,
								error: 'Database connection timeout',
								id: 411,
								startedAt: '2026-01-15T10:20:00.000Z',
								status: 'failed',
								taskName: 'health-check-execution',
							},
						]),
					},
				},
			},
			description: 'Task execution history.',
		},
		'401': UNAUTHORIZED_EXAMPLE,
		'403': FORBIDDEN_EXAMPLE,
	},
	summary: 'Get task execution history (ADMIN+)',
};

const triggerTaskDocs = {
	description:
		'Runs a scheduled task now, outside its interval, and answers when the run has ended. ' +
		'A task that fails still answers 200, with status "failed" and the error message. ' +
		'Returns 404 if the task name is not registered, and 409 if a run of it is in progress. ' +
		'Requires ADMIN role or higher.',
	responses: {
		'200': {
			content: {
				'application/json': {
					examples: {
						failed: dataExample('Task ran and failed', {
							durationMs: 5012,
							error: 'Database connection timeout',
							status: 'failed',
						}),
						success: dataExample('Task ran and completed', {
							durationMs: 842,
							error: null,
							status: 'completed',
						}),
					},
				},
			},
			description: 'The run has ended. Read status to see whether it completed or failed.',
		},
		'401': UNAUTHORIZED_EXAMPLE,
		'403': FORBIDDEN_EXAMPLE,
		'404': notFoundExample('Task'),
		'409': conflictExample('This task is already running'),
	},
	summary: 'Manually trigger a task (ADMIN+)',
};

const updateTaskDocs = {
	description:
		"Update a scheduled task's configuration: its interval (cronExpression, such as 30m " +
		'or 6h) and whether it is enabled. Changes take effect ' +
		'immediately and are persisted across restarts. Requires ADMIN role or higher.',
	responses: {
		'200': {
			content: {
				'application/json': {
					examples: {
						success: dataExample('Task configuration updated', {
							cronExpression: '12h',
							enabled: true,
							name: 'audit-log-archive',
						}),
					},
				},
			},
			description: 'Updated task configuration.',
		},
		'400': {
			content: {
				'application/json': {
					examples: {
						error: {
							summary: 'Invalid schedule expression',
							value: {
								error: 'Invalid schedule expression: "abc"',
								status: 'error',
							},
						},
					},
				},
			},
			description: 'Invalid schedule expression.',
		},
		'401': UNAUTHORIZED_EXAMPLE,
		'403': FORBIDDEN_EXAMPLE,
		'404': notFoundExample('Task'),
	},
	summary: 'Update task configuration (ADMIN+)',
};

export { listTasksDocs, taskHistoryDocs, triggerTaskDocs, updateTaskDocs };
