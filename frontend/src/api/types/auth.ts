import {
	API_KEY_SCOPE_LABELS,
	API_KEY_SCOPES,
	type ApiKeyScope,
	apiKeyScopesForRole,
	type UserRole,
} from 'spernakit-shared';

import type { DataResponse } from './common.ts';

/** User as returned from the API */
interface User {
	createdAt: string;
	email: string;
	emailVerified: boolean;
	failedLoginAttempts: null | number;
	id: number;
	lastLoginAt: null | string;
	lockedUntil: null | string;
	role: UserRole;
	updatedAt: string;
	username: string;
}

/** Display configuration for a single role */
interface RoleDisplay {
	description: string;
	label: string;
}

/** Map of role keys to their display configuration */
type RoleLabels = Record<UserRole, RoleDisplay>;

/** API key as returned from list endpoint */
interface ApiKey {
	createdAt: string;
	createdBy: number;
	expiresAt: null | string;
	id: number;
	isActive: boolean;
	keyName: string;
	keyScope: ApiKeyScope;
	lastUsedAt: null | string;
}

/** A user's keys, those that still work first */
interface ApiKeyListResponse extends DataResponse<ApiKey[]> {
	/** Older keys that no longer work were left out. */
	hasMore: boolean;
}

/** API key creation response (key + secret shown only once) */
interface ApiKeyCreateResponse {
	apiKey: string;
	apiKeySecret: string;
	keyData: ApiKey;
}

/** Security health report user entry */
interface SecurityHealthUser {
	email: string;
	id: number;
	issues: string[];
	username: string;
}

/** Security health report from /auth/security-health */
interface SecurityHealthReport {
	authSettings: {
		enableAccountLocking: boolean;
		lockoutDurationMinutes: number;
		maxLoginAttempts: number;
		minPasswordAgeDays: number;
		passwordExpiryDays: number;
		requirePasswordChange: boolean;
	};
	users: SecurityHealthUser[];
}

export type {
	ApiKey,
	ApiKeyCreateResponse,
	ApiKeyListResponse,
	ApiKeyScope,
	RoleLabels,
	SecurityHealthReport,
	SecurityHealthUser,
	User,
	UserRole,
};

export { API_KEY_SCOPE_LABELS, API_KEY_SCOPES, apiKeyScopesForRole };
