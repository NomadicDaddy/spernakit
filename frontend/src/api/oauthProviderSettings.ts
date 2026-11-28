import type { OAuthProvider } from 'spernakit-shared';

import { apiClient } from './client';

interface OAuthProviderSettings {
	callbackUrlOverride: null | string;
	clientId: string;
	clientSecretLast4: null | string;
	enabled: boolean;
	provider: OAuthProvider;
}

interface OAuthProviderSettingsResponse {
	providers: OAuthProviderSettings[];
}

interface UpdateOAuthProviderPayload {
	callbackUrlOverride?: null | string;
	clientId?: string;
	clientSecret?: string;
	enabled?: boolean;
}

interface TestOAuthProviderResponse {
	data: {
		error?: string;
		provider: OAuthProvider;
		reachable: boolean;
		statusCode?: number;
	};
}

function listOAuthProviderSettings(): Promise<OAuthProviderSettingsResponse> {
	return apiClient.get<OAuthProviderSettingsResponse>('/settings/oauth-providers');
}

function updateOAuthProviderSetting(
	provider: OAuthProvider,
	payload: UpdateOAuthProviderPayload,
): Promise<{ success: boolean }> {
	return apiClient.patch<{ success: boolean }>(`/settings/oauth-providers/${provider}`, {
		body: payload,
	});
}

function testOAuthProviderConnection(provider: OAuthProvider): Promise<TestOAuthProviderResponse> {
	return apiClient.post<TestOAuthProviderResponse>(`/settings/oauth-providers/${provider}/test`, {
		body: {},
	});
}

export { listOAuthProviderSettings, testOAuthProviderConnection, updateOAuthProviderSetting };
export type {
	OAuthProviderSettings,
	OAuthProviderSettingsResponse,
	TestOAuthProviderResponse,
	UpdateOAuthProviderPayload,
};
