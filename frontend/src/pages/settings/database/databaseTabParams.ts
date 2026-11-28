/**
 * The Database tab's query-string rules, kept free of React so the panel links, the programmatic
 * switches and the regression gate (scripts/test-erd-table-select.ts) all read the same rule.
 */

export type Panel = 'data' | 'erd' | 'schema' | 'sql';

/**
 * Applies the panel selection to a query string.
 *
 * `schema` is the default panel and is expressed by the parameter's absence, so a link to it and a
 * programmatic switch to it have to agree on removing rather than setting. They read the rule from
 * here so they cannot disagree.
 *
 * @param params - The current query.
 * @param panel - The panel to show.
 * @returns A new query with the panel rule applied; `params` is not changed.
 */
export function withPanel(params: URLSearchParams, panel: Panel): URLSearchParams {
	const next = new URLSearchParams(params);
	if (panel === 'schema') {
		next.delete('panel');
	} else {
		next.set('panel', panel);
	}
	return next;
}

/**
 * Applies a table selection to a query string: sets or clears `table`, drops the Data panel's page,
 * and, when given a panel, applies that panel's rule in the same update.
 *
 * Choosing a table in the ERD has to change the table and the panel together. Two separate
 * `setSearchParams` updates in one handler each start from the same rendered query, so the second
 * (the switch to Schema) used to drop the table the first had just set.
 *
 * @param params - The current query.
 * @param table - The table to select, or undefined to clear the selection.
 * @param panel - The panel to switch to in the same update, if any.
 * @returns A new query; `params` is not changed and unrelated parameters are kept.
 */
export function withSelectedTable(
	params: URLSearchParams,
	table: string | undefined,
	panel?: Panel,
): URLSearchParams {
	const next = panel === undefined ? new URLSearchParams(params) : withPanel(params, panel);
	if (table) {
		next.set('table', table);
	} else {
		next.delete('table');
	}
	next.delete('dataPage');
	return next;
}
