import { Elysia } from 'elysia';

import { workspaceBrandingRoutes } from './branding.ts';
import { workspaceCrudRoutes } from './crud.ts';
import { workspaceMembersRoutes } from './members.ts';

const workspaceRoutes = new Elysia({ name: 'workspaces-routes' })
	.use(workspaceCrudRoutes)
	.use(workspaceBrandingRoutes)
	.use(workspaceMembersRoutes);

export { workspaceRoutes };
