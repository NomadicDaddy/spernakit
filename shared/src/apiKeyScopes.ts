/**
 * API key scope — permission level granted to an API key.
 *
 * - read:  Read-only access to endpoints
 * - write: Read + write access (create/update/delete)
 * - admin: Full administrative access, including destructive operations
 */

import { ROLE_HIERARCHY, type UserRole } from './roles.ts';

type ApiKeyScope = 'admin' | 'read' | 'write';

const API_KEY_SCOPES = {
	ADMIN: 'admin',
	READ: 'read',
	WRITE: 'write',
} as const;

const API_KEY_SCOPE_LABELS: Record<ApiKeyScope, string> = {
	[API_KEY_SCOPES.ADMIN]: 'Admin',
	[API_KEY_SCOPES.READ]: 'Read',
	[API_KEY_SCOPES.WRITE]: 'Write',
} as const;

/** The role level each scope needs, narrowest scope first. */
const API_KEY_SCOPE_LEVELS: readonly (readonly [ApiKeyScope, number])[] = [
	[API_KEY_SCOPES.READ, ROLE_HIERARCHY.VIEWER],
	[API_KEY_SCOPES.WRITE, ROLE_HIERARCHY.OPERATOR],
	[API_KEY_SCOPES.ADMIN, ROLE_HIERARCHY.ADMIN],
];

/**
 * The scopes a key of this role may carry. The server refuses any other, and the create dialog
 * offers only these.
 *
 * @param role - The role of the key's owner, or of whoever creates it
 * @returns The scopes, narrowest first
 */
function apiKeyScopesForRole(role: UserRole): ApiKeyScope[] {
	return API_KEY_SCOPE_LEVELS.filter(([, level]) => ROLE_HIERARCHY[role] >= level).map(
		([scope]) => scope,
	);
}

export { API_KEY_SCOPE_LABELS, API_KEY_SCOPES, apiKeyScopesForRole };
export type { ApiKeyScope };
