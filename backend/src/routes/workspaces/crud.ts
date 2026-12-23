import { Elysia, t } from 'elysia';
import { WS_CRUD_EVENTS } from 'spernakit-shared';

import type { AuthPayload } from '../../plugins/auth.ts';

import { HTTP_STATUS } from '../../constants/httpStatus.ts';
import { DEFAULT_PAGE, DEFAULT_PAGE_LIMIT } from '../../constants/pagination.ts';
import { assertUser, isSysop } from '../../guards/role.ts';
import { authPlugin } from '../../plugins/auth.ts';
import { workspacePlugin } from '../../plugins/workspace.ts';
import { limitParam, pageParam } from '../../schemas/pagination.ts';
import { actorFields, log as logAudit } from '../../services/auditService.ts';
import { trackEvent } from '../../services/metricsService.ts';
import {
	broadcastCrudToAdmins,
	broadcastCrudToWorkspace,
} from '../../services/websocketService.ts';
import {
	create,
	getById,
	isDefaultWorkspace,
	list,
	softDelete,
	update,
} from '../../services/workspaceService.ts';
import { dataResponse, paginatedResponse, successResponse } from '../../utils/apiResponse.ts';
import {
	conflictError,
	type ErrorResponse,
	isUniqueConstraintError,
	notFoundError,
	RESOURCE_ERROR_CODES,
} from '../../utils/errorResponse.ts';
import { resolveFileWithAccess } from '../files/file-helpers.ts';
import {
	createWorkspaceDocs,
	deleteWorkspaceDocs,
	getWorkspaceByIdDocs,
	listWorkspacesDocs,
	updateWorkspaceDocs,
} from './crud.docs.ts';
import {
	buildWorkspaceUpdateAuditDetails,
	type WorkspaceSettingsInput,
} from './workspace-audit.ts';
import { findWorkspaceOrThrow, type SetWithStatus } from './workspace-helpers.ts';

interface CreateWorkspaceBody {
	description?: string;
	name: string;
	slug: string;
}

interface CreateWorkspaceContext {
	body: CreateWorkspaceBody;
	set: { status?: number | string };
	user: AuthPayload | null;
}

interface UpdateWorkspaceBody {
	description?: string;
	name?: string;
	settings?: WorkspaceSettingsInput;
}

interface UpdateWorkspaceContext {
	body: UpdateWorkspaceBody;
	params: { id: number };
	set: SetWithStatus;
	user: AuthPayload | null;
}

interface DeleteWorkspaceContext {
	params: { id: number };
	set: SetWithStatus;
	user: AuthPayload | null;
}

function logoIdOf(settings: null | undefined | WorkspaceSettingsInput): number | undefined {
	return settings?.branding?.logoFileId;
}

/**
 * Refuse a new logo the caller may not choose. Saving a file as the logo shows it to every member,
 * so it must be a file of this workspace that the caller may read. An unchanged id passes, because
 * every settings tab sends it back.
 */
function refuseNewLogo(
	body: UpdateWorkspaceBody,
	before: NonNullable<ReturnType<typeof getById>>,
	set: SetWithStatus,
	user: AuthPayload,
): ErrorResponse | undefined {
	const fileId = logoIdOf(body.settings);
	if (fileId === undefined || fileId === logoIdOf(before.settings)) return undefined;

	const logo = resolveFileWithAccess({ fileId, set, user, workspaceId: before.id });
	return logo.error ? logo.response : undefined;
}

function handleUpdateWorkspace({ body, params, set, user }: UpdateWorkspaceContext) {
	const authUser = assertUser(user);
	const id = params.id;

	// Fetch current workspace to compute settings diff
	const before = getById(id);
	const beforeSettings = before?.settings ?? null;

	const refusedLogo = before && refuseNewLogo(body, before, set, authUser);
	if (refusedLogo) return refusedLogo;

	const result = update(id, {
		description: body.description,
		name: body.name,
		settings: body.settings,
		updatedBy: authUser.id,
	});
	if (!result) {
		set.status = HTTP_STATUS.NOT_FOUND;
		return notFoundError('Workspace');
	}

	const auditDetails = buildWorkspaceUpdateAuditDetails(body, beforeSettings);

	logAudit({
		action: 'WORKSPACE_UPDATE',
		details: auditDetails,
		entityId: String(id),
		entityType: 'workspace',
		...actorFields(authUser),
		workspaceId: id,
	});
	broadcastCrudToWorkspace(id, WS_CRUD_EVENTS.WORKSPACE_UPDATED, { id });
	return dataResponse(result);
}

function handleDeleteWorkspace({ params, set, user }: DeleteWorkspaceContext) {
	const authUser = assertUser(user);
	const id = params.id;

	if (isDefaultWorkspace(id)) {
		set.status = HTTP_STATUS.CONFLICT;
		return conflictError(
			'The default workspace cannot be deleted. New accounts are joined to it when they register.',
			RESOURCE_ERROR_CODES.RESOURCE_PROTECTED,
		);
	}

	const deleted = softDelete(id, authUser.id);
	if (!deleted) {
		set.status = HTTP_STATUS.NOT_FOUND;
		return notFoundError('Workspace');
	}

	logAudit({
		action: 'WORKSPACE_DELETE',
		entityId: String(id),
		entityType: 'workspace',
		...actorFields(authUser),
		workspaceId: id,
	});
	broadcastCrudToWorkspace(id, WS_CRUD_EVENTS.WORKSPACE_DELETED, { id });
	return successResponse();
}

function handleCreateWorkspace({ body, set, user }: CreateWorkspaceContext) {
	const authUser = assertUser(user);
	try {
		const workspace = create({
			description: body.description,
			name: body.name,
			ownerId: authUser.id,
			slug: body.slug,
		});

		trackEvent({
			eventCategory: 'conversion',
			eventName: 'workspace_created',
			metadata: { workspaceName: body.name },
			userId: authUser.id,
			workspaceId: workspace.id,
		});

		logAudit({
			action: 'WORKSPACE_CREATE',
			details: { name: body.name, slug: body.slug },
			entityId: String(workspace.id),
			entityType: 'workspace',
			...actorFields(authUser),
			workspaceId: workspace.id,
		});
		broadcastCrudToAdmins(WS_CRUD_EVENTS.WORKSPACE_CREATED, { id: workspace.id });
		set.status = HTTP_STATUS.CREATED;
		return dataResponse(workspace);
	} catch (err) {
		if (isUniqueConstraintError(err)) {
			set.status = HTTP_STATUS.CONFLICT;
			return conflictError(err.message);
		}
		throw err;
	}
}

const workspaceCrudRoutes = new Elysia({
	detail: { tags: ['Workspaces'] },
	prefix: '/workspaces',
})
	.use(authPlugin)
	.use(workspacePlugin)
	.get(
		'/',
		({ query, user }) => {
			const authUser = assertUser(user);
			const userIsSysop = isSysop(authUser);
			const result = list({
				isSysop: userIsSysop,
				limit: query.limit ?? DEFAULT_PAGE_LIMIT,
				page: query.page ?? DEFAULT_PAGE,
				userId: authUser.id,
			});
			return paginatedResponse(result);
		},
		{
			detail: listWorkspacesDocs,
			query: t.Object({
				limit: limitParam(),
				page: pageParam(),
			}),
			requireAuth: true,
		},
	)
	// API-only: No frontend caller (list endpoint covers UI needs). Available for API-key consumers.
	.get(
		'/:id',
		({ params, set }) => {
			const id = params.id;
			const result = findWorkspaceOrThrow(id, set);
			if (result.error) return result.error;

			return dataResponse(result.workspace);
		},
		{
			detail: getWorkspaceByIdDocs,
			params: t.Object({ id: t.Numeric({ minimum: 1 }) }),
			requireAuth: true,
			requireWorkspaceMemberParam: true,
		},
	)
	.post('/', handleCreateWorkspace, {
		body: t.Object({
			description: t.Optional(t.String({ maxLength: 1000 })),
			name: t.String({ maxLength: 255, minLength: 1 }),
			slug: t.String({ maxLength: 100, minLength: 1, pattern: '^[a-zA-Z0-9_-]+$' }),
		}),
		detail: createWorkspaceDocs,
		requireRole: 'ADMIN',
	})
	.put('/:id', handleUpdateWorkspace, {
		body: t.Object({
			description: t.Optional(t.String({ maxLength: 1000 })),
			name: t.Optional(t.String({ maxLength: 255, minLength: 1 })),
			settings: t.Optional(
				t.Object({
					branding: t.Optional(
						t.Object({
							accentColor: t.Optional(t.String({ maxLength: 7 })),
							logoFileId: t.Optional(t.Integer()),
						}),
					),
					currency: t.Optional(t.String({ maxLength: 10 })),
					defaultDashboardId: t.Optional(t.Integer()),
					timezone: t.Optional(t.String({ maxLength: 100 })),
				}),
			),
		}),
		detail: updateWorkspaceDocs,
		params: t.Object({ id: t.Numeric({ minimum: 1 }) }),
		requireAuth: true,
		requireWorkspaceAdminParam: true,
	})
	.delete('/:id', handleDeleteWorkspace, {
		detail: deleteWorkspaceDocs,
		params: t.Object({ id: t.Numeric({ minimum: 1 }) }),
		requireAuth: true,
		requireWorkspaceAdminParam: true,
	});

export { workspaceCrudRoutes };
