import { Elysia, t } from 'elysia';

import { HTTP_STATUS } from '../constants/httpStatus.ts';
import { SERVICE_ERRORS } from '../constants/serviceResults.ts';
import { assertUser } from '../guards/role.ts';
import { type AuthPayload, authPlugin } from '../plugins/auth.ts';
import { actorFields } from '../services/auditService.ts';
import {
	changeTaskConfig,
	getTaskHistory,
	getTaskList,
	parseInterval,
	triggerTask,
} from '../services/schedulerService.ts';
import { dataResponse } from '../utils/apiResponse.ts';
import { badRequestError, conflictError, notFoundError } from '../utils/errorResponse.ts';
import { listTasksDocs, taskHistoryDocs, triggerTaskDocs, updateTaskDocs } from './tasks.docs.ts';

interface UpdateTaskBody {
	cronExpression?: string;
	enabled?: boolean;
}

interface UpdateTaskContext {
	body: UpdateTaskBody;
	params: { name: string };
	set: { status?: number | string };
	user: AuthPayload | null;
}

function handleUpdateTask({ body, params, set, user }: UpdateTaskContext) {
	const actor = actorFields(assertUser(user));
	// Validate cronExpression if provided
	if (body.cronExpression !== undefined) {
		try {
			parseInterval(body.cronExpression);
		} catch {
			set.status = HTTP_STATUS.BAD_REQUEST;
			return badRequestError(
				`Invalid schedule expression: "${body.cronExpression}". ` +
					'Expected format: "6h", "30m", "10s", "5000ms", or a raw millisecond number.',
			);
		}
	}

	const updated = changeTaskConfig(params.name, body, actor);
	if (!updated) {
		set.status = HTTP_STATUS.NOT_FOUND;
		return notFoundError('Task');
	}
	return dataResponse(updated);
}

const taskRoutes = new Elysia({ detail: { tags: ['Tasks'] }, prefix: '/tasks' })
	.use(authPlugin)
	.get(
		'/',
		() => {
			return dataResponse(getTaskList());
		},
		{
			detail: listTasksDocs,
			requireRole: 'ADMIN',
		},
	)
	.get(
		'/:name/history',
		({ params }) => {
			return dataResponse(getTaskHistory(params.name));
		},
		{
			detail: taskHistoryDocs,
			params: t.Object({
				name: t.String({ maxLength: 100, minLength: 1, pattern: '^[a-z][a-z0-9_-]*$' }),
			}),
			requireRole: 'ADMIN',
		},
	)
	.post(
		'/:name/trigger',
		async ({ params, set, user }) => {
			const result = await triggerTask(params.name, actorFields(assertUser(user)));
			if (result.error === SERVICE_ERRORS.TASK_NOT_FOUND) {
				set.status = HTTP_STATUS.NOT_FOUND;
				return notFoundError('Task');
			}
			if (result.error === SERVICE_ERRORS.TASK_ALREADY_RUNNING) {
				set.status = HTTP_STATUS.CONFLICT;
				return conflictError('This task is already running');
			}
			return dataResponse(result);
		},
		{
			detail: triggerTaskDocs,
			params: t.Object({
				name: t.String({ maxLength: 100, minLength: 1, pattern: '^[a-z][a-z0-9_-]*$' }),
			}),
			requireRole: 'ADMIN',
		},
	)
	.patch('/:name', handleUpdateTask, {
		body: t.Object({
			cronExpression: t.Optional(
				t.String({ maxLength: 20, minLength: 1, pattern: '^\\d+(ms|[dhms])$' }),
			),
			enabled: t.Optional(t.Boolean()),
		}),
		detail: updateTaskDocs,
		params: t.Object({
			name: t.String({ maxLength: 100, minLength: 1, pattern: '^[a-z][a-z0-9_-]*$' }),
		}),
		requireRole: 'ADMIN',
	});

export { taskRoutes };
