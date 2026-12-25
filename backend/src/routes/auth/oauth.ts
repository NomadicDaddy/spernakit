import { Elysia, t } from 'elysia';

import {
	badRequestExample,
	dataExample,
	notFoundExample,
	RATE_LIMITED_EXAMPLE,
} from '../../constants/responseExamples.ts';
import { authPlugin } from '../../plugins/auth.ts';
import { getEnabledProviders } from '../../services/oauthService.ts';
import { dataResponse } from '../../utils/apiResponse.ts';
import { handleOAuthCallback, handleOAuthRedirect } from './oauth-handlers.ts';

const providerParam = t.Object({
	provider: t.Union([t.Literal('github'), t.Literal('google'), t.Literal('microsoft')]),
});

const authOAuthRoutes = new Elysia({ detail: { tags: ['Auth'] }, prefix: '/auth' })
	.use(authPlugin)
	.get(
		'/oauth/providers',
		async () => {
			return dataResponse({ providers: await getEnabledProviders() });
		},
		{
			detail: {
				description:
					'Returns the OAuth providers that are enabled and fully configured, so that signing ' +
					'in with them can start (e.g., GitHub, Google). No authentication required. Returns ' +
					'{ data: { providers: string[] } }.',
				responses: {
					'200': {
						content: {
							'application/json': {
								examples: {
									success: dataExample('Two providers enabled', {
										providers: ['github', 'google'],
									}),
								},
							},
						},
						description: 'List of enabled OAuth provider names.',
					},
				},
				summary: 'List enabled OAuth providers',
			},
		},
	)
	.get('/oauth/:provider', handleOAuthRedirect, {
		detail: {
			description:
				'Initiates an OAuth login flow by redirecting the user to the specified ' +
				'provider authorization URL. Supported providers depend on the server config. ' +
				'Returns 404 if the provider is not enabled or does not exist.',
			responses: {
				'302': { description: 'Redirect to the provider authorization URL.' },
				'404': notFoundExample('OAuth provider'),
			},
			summary: 'Redirect to OAuth provider',
		},
		params: providerParam,
	})
	.get('/oauth/:provider/callback', handleOAuthCallback, {
		detail: {
			description:
				'Handles the OAuth callback after the user authorizes with an external ' +
				'provider. Exchanges the authorization code for tokens, signs in the linked ' +
				'account or creates a new one, sets auth cookies, and redirects to ' +
				'/auth/callback. An account with MFA is redirected to /mfa-verify without cookies. ' +
				'Returns 400 with AUTH_OAUTH_FAILED if the code is missing or the exchange fails.',
			responses: {
				'302': { description: 'Signed in: cookies set, redirecting.' },
				'400': badRequestExample('Missing authorization code', 'AUTH_OAUTH_FAILED'),
				'429': RATE_LIMITED_EXAMPLE,
			},
			summary: 'Handle OAuth provider callback',
		},
		params: providerParam,
		query: t.Object({
			code: t.Optional(t.String({ maxLength: 2048 })),
			error: t.Optional(t.String({ maxLength: 256 })),
			state: t.Optional(t.String({ maxLength: 512 })),
		}),
	});

export { authOAuthRoutes };
