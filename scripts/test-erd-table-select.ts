#!/usr/bin/env bun
/**
 * Regression test for audit-frontend-1795847861-selecting-an-erd-table-opens-schema-without-the-
 * chosen-table: choosing a table in Settings > Database > ERD opens Schema with that table.
 *
 * The defect: handleSelectTable made two `setSearchParams` updates, one setting `table` and one
 * switching the panel. react-router builds each update from the query the component rendered with
 * (frontend/node_modules/react-router, `setSearchParams` in dom/lib.js), so the second update,
 * built without the new `table`, replaced the first. From an ERD with no table selected the page
 * landed on Schema with nothing chosen; with another table already selected it opened that one.
 * The pointer and keyboard paths both call the same ErdPanel `onSelectTable`, so one rule covers
 * both.
 *
 * The rule now lives in frontend/src/pages/settings/database/databaseTabParams.ts, and the handler
 * makes one update with withSelectedTable. Cases:
 * 1. From the ERD with no table, choosing `users` gives Schema (no `panel`) with `table=users`.
 * 2. From the ERD with `workspaces` selected and a Data page set, choosing `users` gives Schema,
 *    `table=users`, no `dataPage`, and the unrelated parameter kept.
 * 3. A selection without a panel (Schema and Data) keeps the panel as it is.
 * 4. Clearing the selection removes `table` and `dataPage` only.
 * 5. withPanel keeps its rule: Schema removes `panel`, any other panel sets it.
 * 6. Control: the old two-update handler, replayed the way react-router evaluates it (both updates
 *    from the same rendered query, the later one winning), loses the chosen table in cases 1 and 2.
 *    This shows the cases above catch the defect.
 *
 * The page itself, by pointer and keyboard from both starting states, is TC-006 in
 * tests/regression-suite.md, which runs in-page events against the built app.
 */
import { exit } from 'node:process';

import {
	withPanel,
	withSelectedTable,
} from '../frontend/src/pages/settings/database/databaseTabParams.ts';

const failures: string[] = [];
let checks = 0;
function expectQuery(actual: URLSearchParams, expected: string, label: string): void {
	checks += 1;
	const got = new URLSearchParams(actual);
	got.sort();
	const want = new URLSearchParams(expected);
	want.sort();
	if (got.toString() !== want.toString()) {
		failures.push(`${label}: expected "${want.toString()}", got "${got.toString()}"`);
	}
}

/** The pre-fix handler's updates, replayed from one rendered query as react-router applies them. */
function oldErdSelection(rendered: URLSearchParams, table: string): URLSearchParams {
	const tableUpdate = withSelectedTable(rendered, table);
	const panelUpdate = withPanel(rendered, 'schema');
	// Both navigations use replace, so the later update is the URL the user is left with.
	return [tableUpdate, panelUpdate].at(-1) ?? rendered;
}

const fromEmptyErd = new URLSearchParams('panel=erd');
const fromErdWithTable = new URLSearchParams('panel=erd&table=workspaces&dataPage=3&tab=database');

expectQuery(withSelectedTable(fromEmptyErd, 'users', 'schema'), 'table=users', '1');
expectQuery(
	withSelectedTable(fromErdWithTable, 'users', 'schema'),
	'table=users&tab=database',
	'2',
);
expectQuery(
	withSelectedTable(new URLSearchParams('panel=data&table=a&dataPage=2'), 'b'),
	'panel=data&table=b',
	'3, Data',
);
expectQuery(withSelectedTable(new URLSearchParams('table=a'), 'b'), 'table=b', '3, Schema');
expectQuery(
	withSelectedTable(new URLSearchParams('panel=data&table=a&dataPage=2&tab=x'), undefined),
	'panel=data&tab=x',
	'4',
);
expectQuery(withPanel(new URLSearchParams('panel=erd&table=a'), 'schema'), 'table=a', '5, schema');
expectQuery(withPanel(new URLSearchParams('table=a'), 'sql'), 'panel=sql&table=a', '5, sql');

checks += 1;
const oldEmpty = oldErdSelection(fromEmptyErd, 'users');
const oldStale = oldErdSelection(fromErdWithTable, 'users');
if (oldEmpty.get('table') !== null || oldStale.get('table') !== 'workspaces') {
	failures.push(
		`6: the replayed old handler should lose the choice, got "${oldEmpty.toString()}" and "${oldStale.toString()}"`,
	);
}

if (failures.length > 0) {
	console.error(
		`erd table select: ${String(failures.length)} failure(s) of ${String(checks)} checks`,
	);
	for (const failure of failures) console.error(`  - ${failure}`);
	exit(1);
}
console.log(`erd table select: all ${String(checks)} checks passed`);
