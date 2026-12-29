import { t } from 'elysia';

import type { WorkspaceSettingsInput } from './workspace-audit.ts';

/** The settings a request may change. A stored setting that isn't named here belongs to the app. */
const workspaceSettingsSchema = t.Object({
	branding: t.Optional(
		t.Object({
			accentColor: t.Optional(t.String({ maxLength: 7 })),
			logoFileId: t.Optional(t.Integer()),
		}),
	),
	currency: t.Optional(t.String({ maxLength: 10 })),
	defaultDashboardId: t.Optional(t.Integer()),
	timezone: t.Optional(t.String({ maxLength: 100 })),
});

/**
 * The settings to store when a request changes them. The request replaces every setting the schema
 * names, so one it leaves out is cleared. A stored setting the schema doesn't name is kept as it is.
 *
 * @param input - The settings of the request, if it has any
 * @param stored - The settings stored now
 * @returns What to store; undefined when the request changes no settings
 */
function settingsToStore(
	input: undefined | WorkspaceSettingsInput,
	stored: null | undefined | WorkspaceSettingsInput,
): undefined | WorkspaceSettingsInput {
	if (input === undefined) return undefined;
	const isKnown = ([key]: [string, unknown]) =>
		Object.hasOwn(workspaceSettingsSchema.properties, key);
	return Object.fromEntries([
		...Object.entries(stored ?? {}).filter((entry) => !isKnown(entry)),
		...Object.entries(input).filter(isKnown),
	]);
}

export { settingsToStore, workspaceSettingsSchema };
