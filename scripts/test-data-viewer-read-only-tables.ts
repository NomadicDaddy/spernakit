#!/usr/bin/env bun
/**
 * Gate: the data panel offers no change the server refuses
 * (remediation-20261205-database-console-ui-offers-what-the-server-refuses).
 *
 * Reads the real table list from a throwaway database and renders the real panel with it, as a
 * SYSOP with safe mode off. For every table in MUTATION_DENIED_TABLES it asserts that there is no
 * Insert button, no Delete button and no Actions column, and that the panel says "Read-only table".
 * The `notifications` table is the control and shows all three. With safe mode on, or while the
 * table list is still missing, the control shows none of them either.
 *
 * Run: bun scripts/test-data-viewer-read-only-tables.ts
 */
import { resolve } from 'node:path';

import { initializeConfig } from '../backend/src/config/configLoader.ts';
import {
	listTables,
	MUTATION_DENIED_TABLES,
} from '../backend/src/services/database-admin/schemaIntrospection.ts';
import {
	createChecks,
	loadFromFrontend,
	loadFrontendApp,
	seedBrowserGlobals,
	visibleText,
} from './lib/frontend-render.ts';
import { startTempDatabase } from './lib/temp-db-app.ts';

const CONTROL = 'notifications';
const LABEL = 'Read-only table';
const { assert, finish } = createChecks('data-viewer-read-only-tables');

initializeConfig();
const world = startTempDatabase(resolve(import.meta.dir, '..'), 'spernakit-data-viewer-');
const tables = listTables();
await world.dispose();

seedBrowserGlobals('/settings/database');
const app = await loadFrontendApp();
const { DataViewerPanel } = await loadFromFrontend<{ DataViewerPanel: unknown }>(
	'./src/pages/settings/database/DataViewerPanel.tsx',
);
app.signInAs('SYSOP');

interface World {
	hasTables: boolean;
	safeMode: boolean;
}
const NORMAL: World = { hasTables: true, safeMode: false };

interface Shown {
	hasLabel: boolean;
	/** The write controls the panel shows, by name. */
	writes: string;
}

function show(tableName: string, { hasTables, safeMode }: World = NORMAL): Shown {
	const client = app.makeClient();
	const key = (...rest: unknown[]): unknown[] => ['database-admin', ...rest];
	if (hasTables) client.setQueryData(key('schema'), { data: tables });
	client.setQueryData(key('safe-mode'), { data: { enabled: safeMode } });
	client.setQueryData(key('table', tableName), {
		data: {
			columns: [{ name: 'id' }, { name: 'note' }],
			foreignKeys: [],
			indexes: [],
			tableName,
		},
	});
	client.setQueryData(key('data', tableName, 1, 20, false), {
		data: [{ id: 1, note: 'a row' }],
		total: 1,
	});
	const markup = app.render(client, app.react.createElement(DataViewerPanel, { tableName }));
	const text = visibleText(markup);
	assert(text.includes('a row'), `control: ${tableName} must show its row; it rendered: ${text}`);
	const marks: [string, boolean][] = [
		['insert', text.includes('Insert')],
		['delete', markup.includes('aria-label="Delete row"')],
		['actions', text.includes('Actions')],
	];
	const writes = marks.filter(([, isShown]) => isShown).map(([name]) => name);
	return { hasLabel: text.includes(LABEL), writes: writes.join() };
}

for (const tableName of MUTATION_DENIED_TABLES) {
	const denied = show(tableName);
	assert(denied.writes === '', `${tableName} must offer no change, got ${denied.writes}`);
	assert(denied.hasLabel, `${tableName} must say "${LABEL}"`);
}

const control = show(CONTROL);
assert(
	control.writes === 'insert,delete,actions',
	`${CONTROL} must offer all, got ${control.writes}`,
);
assert(!control.hasLabel, `${CONTROL} must not say "${LABEL}"`);
const safe = show(CONTROL, { ...NORMAL, safeMode: true });
assert(safe.writes === '', `safe mode must hide every change, got ${safe.writes}`);
const unknown = show(CONTROL, { ...NORMAL, hasTables: false });
assert(unknown.writes === '', `an unknown table must offer no change, got ${unknown.writes}`);
assert(!unknown.hasLabel, 'a table must not be called read-only before the list is here');

finish();
