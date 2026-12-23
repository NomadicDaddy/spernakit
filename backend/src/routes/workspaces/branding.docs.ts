import {
	FORBIDDEN_EXAMPLE,
	notFoundExample,
	UNAUTHORIZED_EXAMPLE,
} from '../../constants/responseExamples.ts';

const getWorkspaceLogoDocs = {
	description:
		'Returns the PNG, JPEG, GIF or WebP image saved as the workspace logo. Any member of the ' +
		'workspace can read it, whoever uploaded it, and no X-Workspace-ID header is needed. ' +
		'Returns 404 when no logo is saved, or when the saved file was deleted, belongs to another ' +
		'workspace or has any other format, SVG included.',
	responses: {
		'200': { description: 'The logo image, with its own Content-Type.' },
		'401': UNAUTHORIZED_EXAMPLE,
		'403': FORBIDDEN_EXAMPLE,
		'404': notFoundExample('Workspace logo'),
	},
	summary: "Get a workspace's logo",
};

export { getWorkspaceLogoDocs };
