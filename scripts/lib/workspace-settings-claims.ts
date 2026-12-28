/**
 * The settings claims of `scripts/test-workspace-subresource-existence.ts`.
 *
 * A derived app may keep a setting of its own beside the four the settings form knows. Saving any
 * tab of that form used to replace the settings as a whole, which deleted such a setting without a
 * word: Quorumail lost its workspaces' disclosure texts that way.
 */
import { getDb } from '../../backend/src/db/index.ts';
import { auditLogs } from '../../backend/src/db/schema/auditLogs.ts';
import { workspaces } from '../../backend/src/db/schema/workspaces.ts';
import { create, update } from '../../backend/src/services/workspaceService.ts';
import { assert } from './workspace-subresource-tally.ts';
import { type App, call, type World } from './workspace-subresource-world.ts';

type Settings = Record<string, unknown>;

/** What an app stored beside the form's own settings: one value of each shape JSON can hold. */
const OWN: Settings = { ownList: [1, { deep: true }], ownNull: null, ownText: 'keep me' };

const FORM: Settings = {
	branding: { accentColor: '#112233' },
	currency: 'EUR',
	defaultDashboardId: 7,
	timezone: 'UTC',
};

function storedSettings(id: number): null | Settings {
	const row = getDb()
		.select()
		.from(workspaces)
		.all()
		.find((workspace) => workspace.id === id);
	return (row?.settings as null | Settings | undefined) ?? null;
}

/** The settings named by the newest audit entry about a change of this workspace. */
function auditedSettings(id: number): string[] {
	const entry = getDb()
		.select()
		.from(auditLogs)
		.all()
		.filter((row) => row.action === 'WORKSPACE_UPDATE' && row.entityId === String(id))
		.at(-1);
	const details = entry?.details as { settingsDiff?: Settings } | null | undefined;
	return Object.keys(details?.settingsDiff ?? {}).sort();
}

/** One save, and what it has to leave behind. */
interface Case {
	audited: string[];
	before?: Settings;
	body: Settings;
	stored: Settings;
	what: string;
}

const { currency: _currency, ...FORM_WITHOUT_CURRENCY } = FORM;

const CASES: Case[] = [
	{
		audited: ['timezone'],
		before: { ...FORM, ...OWN },
		body: { settings: { ...FORM, timezone: 'Europe/Berlin' } },
		stored: { ...FORM, ...OWN, timezone: 'Europe/Berlin' },
		what: "saving one of the form's settings must keep every setting the form doesn't know",
	},
	{
		audited: ['currency'],
		before: { ...FORM, ...OWN },
		body: { settings: FORM_WITHOUT_CURRENCY },
		stored: { ...FORM_WITHOUT_CURRENCY, ...OWN },
		what: "leaving out one of the form's settings must still clear it, and only it",
	},
	{
		audited: ['branding', 'currency', 'defaultDashboardId', 'timezone'],
		before: { ...FORM, ...OWN },
		body: { settings: {} },
		stored: OWN,
		what: "empty settings must clear the form's four and nothing else",
	},
	{
		audited: [],
		before: { ...FORM, ...OWN },
		body: { name: 'Renamed' },
		stored: { ...FORM, ...OWN },
		what: 'a request without settings must change none',
	},
	{
		audited: ['currency'],
		before: { ...FORM, ...OWN },
		body: { settings: { ...FORM, currency: 'USD', ownNew: 1, ownText: 'changed' } },
		stored: { ...FORM, ...OWN, currency: 'USD' },
		what: "a request must not set or change a setting the form doesn't know",
	},
	{
		audited: ['currency'],
		body: { settings: { currency: 'EUR', ownNew: 1 } },
		stored: { currency: 'EUR' },
		what: 'a workspace without settings must take the first ones',
	},
];

function isSame(a: unknown, b: unknown): boolean {
	return Bun.deepEquals(a, b, true);
}

/** Saving the settings form changes the form's settings, and no others. */
export async function checkFormKeepsOtherSettings(app: App, world: World): Promise<void> {
	for (const [index, { audited, before, body, stored, what }] of CASES.entries()) {
		const slug = `settings-of-its-own-${String(index)}`;
		const { id } = create({ name: slug, ownerId: world.sysop.userId, slug });
		if (before) update(id, { settings: before });
		const response = await call(app, 'PUT', `/workspaces/${String(id)}`, world.sysop, body);
		assert(
			response.status === 200,
			`${what}, and the save answered ${String(response.status)}`,
		);

		const after = storedSettings(id);
		assert(isSame(after, stored), `${what}; stored is ${JSON.stringify(after)}`);
		const { data } = (await response.json()) as { data?: { settings: unknown } };
		assert(isSame(data?.settings, after), `${what}, and the answer must say what is stored`);

		const named = auditedSettings(id);
		assert(
			isSame(named, audited),
			`${what}, and the audit entry must name ${audited.join(', ') || 'none'}, not ${named.join(', ') || 'none'}`,
		);
	}
}
