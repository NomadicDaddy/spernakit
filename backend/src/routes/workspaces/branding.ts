import { Elysia, t } from 'elysia';

import { HTTP_STATUS } from '../../constants/httpStatus.ts';
import { authPlugin } from '../../plugins/auth.ts';
import { workspacePlugin } from '../../plugins/workspace.ts';
import { download } from '../../services/fileService.ts';
import { getById } from '../../services/workspaceService.ts';
import { notFoundError } from '../../utils/errorResponse.ts';
import { getWorkspaceLogoDocs } from './branding.docs.ts';
import { type SetWithStatus } from './workspace-helpers.ts';

/** The image types a logo is served as. SVG is left out because it can carry script. */
const LOGO_MIME_TYPES = new Set(['image/gif', 'image/jpeg', 'image/png', 'image/webp']);

/**
 * Serve the logo a workspace saved, to any member of it.
 *
 * The Files download cannot do this: it needs a workspace header, which an `<img>` cannot send, and
 * it lets a member read only the files they uploaded. The file id comes from the saved settings and
 * never from the request, so this opens no other file, and it must belong to the same workspace.
 */
async function handleGetWorkspaceLogo({
	params,
	set,
}: {
	params: { id: number };
	set: SetWithStatus;
}) {
	const logoFileId = getById(params.id)?.settings?.branding?.logoFileId;
	const logo = logoFileId ? await download(logoFileId, params.id) : null;
	if (!logo || !LOGO_MIME_TYPES.has(logo.mimeType)) {
		set.status = HTTP_STATUS.NOT_FOUND;
		return notFoundError('Workspace logo');
	}

	set.headers['content-type'] = logo.mimeType;
	set.headers['x-content-type-options'] = 'nosniff';
	return new Response(new Uint8Array(logo.data));
}

const workspaceBrandingRoutes = new Elysia({
	detail: { tags: ['Workspaces'] },
	prefix: '/workspaces',
})
	.use(authPlugin)
	.use(workspacePlugin)
	.get('/:id/branding/logo', handleGetWorkspaceLogo, {
		detail: getWorkspaceLogoDocs,
		params: t.Object({ id: t.Numeric({ minimum: 1 }) }),
		requireAuth: true,
		requireWorkspaceMemberParam: true,
	});

export { workspaceBrandingRoutes };
