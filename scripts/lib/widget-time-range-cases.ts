/**
 * Cases for `test:dashboard-share-revoke`: the API takes a widget's time range only from the shared
 * list, WIDGET_TIME_RANGES.
 *
 * Creating, changing and importing a dashboard each accept a value from the list and answer
 * anything else with a 400, and a refused change leaves the stored widgets alone. Only the change is
 * asked for every value, since an account can have a limited number of dashboards. Every built-in
 * template makes widgets whose ranges are on the list. A dashboard that holds an older value is
 * exported with the default, so that its file can be imported.
 */
import { getDb } from '../../backend/src/db/index.ts';
import { dashboardWidgets } from '../../backend/src/db/schema/dashboards.ts';
import { WIDGET_TIME_RANGES } from '../../shared/src/index.ts';

type Assert = (condition: boolean, message: string) => void;
type Call = (method: string, path: string, body?: unknown) => Promise<Response>;

interface DashboardAnswer {
	data?: { id?: number; widgets?: { timeRange: string }[] };
}

/** Values the API used to store: one the page read as six hours, and one it could even use. */
const REFUSED = ['yesterday', '90d'];

function dashboardWith(timeRange: string): object {
	const widget = {
		col: 0,
		height: 2,
		metricType: 'cpu_usage',
		row: 0,
		timeRange,
		title: 'CPU',
		widgetType: 'stat_card',
		width: 3,
	};
	return { name: 'Time ranges', version: 1, widgets: [widget] };
}

async function rangesIn(response: Response): Promise<string> {
	const { data } = (await response.json()) as DashboardAnswer;
	return (data?.widgets ?? []).map((widget) => widget.timeRange).join();
}

/**
 * Run every case.
 *
 * @param call - Sends a request as a signed-in owner in a workspace.
 * @param assert - The gate's assertion collector.
 */
export async function widgetTimeRanges(call: Call, assert: Assert): Promise<void> {
	const made = await call('POST', '/dashboards', dashboardWith('6h'));
	const id = ((await made.json()) as DashboardAnswer).data?.id;
	assert(id !== undefined, `a dashboard with a 6h widget is created, got ${String(made.status)}`);
	const own = `/dashboards/${String(id)}`;
	const routes = [
		['POST', '/dashboards', 201, ['1h']],
		['PUT', own, 200, WIDGET_TIME_RANGES],
		['POST', '/dashboards/import', 201, ['30d']],
	] as const;

	for (const [method, path, accepted, ranges] of routes) {
		for (const timeRange of ranges) {
			const response = await call(method, path, dashboardWith(timeRange));
			const label = `${method} ${path} with ${timeRange}`;
			assert(response.status === accepted, `${label} answers ${String(response.status)}`);
			const stored = await rangesIn(response);
			assert(stored === timeRange, `${label} stores "${stored}"`);
		}
		for (const timeRange of REFUSED) {
			const { status } = await call(method, path, dashboardWith(timeRange));
			assert(status === 400, `${method} ${path} with ${timeRange} answers ${String(status)}`);
		}
	}
	const kept = await rangesIn(await call('GET', own));
	assert(kept === WIDGET_TIME_RANGES.at(-1), `a refused change left "${kept}" stored`);

	getDb().update(dashboardWidgets).set({ timeRange: '90d' }).run();
	const file = (await (await call('GET', `${own}/export`)).json()) as { data?: object };
	const again = await call('POST', '/dashboards/import', file.data ?? file);
	const imported = `${String(again.status)} ${await rangesIn(again)}`;
	assert(imported === '201 6h', `an export with an older value imports as ${imported}`);

	const list = (await (await call('GET', '/dashboards/templates')).json()) as {
		data: { id: string }[];
	};
	assert(list.data.length > 0, 'there are built-in templates to check');
	for (const { id: templateId } of list.data) {
		const response = await call('POST', '/dashboards/from-template', { templateId });
		const ranges = (await rangesIn(response)).split(',');
		const isListed = ranges.every((range) => WIDGET_TIME_RANGES.some((r) => r === range));
		assert(isListed, `the template ${templateId} uses ${ranges.join()}`);
	}
}
