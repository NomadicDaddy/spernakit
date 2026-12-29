/**
 * Cases for `test:dashboard-not-found`: what a dashboard page sends and shows after a write, driven
 * through the real hooks with the answers stubbed.
 */
import { type FrontendApp, loadFromFrontend, stubWrites } from './frontend-render.ts';

type Assert = (condition: boolean, message: string) => void;

const DASHBOARD_ID = 4242;

/**
 * Two writes in a row, the second before any refetch: it must build on what the first one saved.
 * Every save replaces all widget ids, so removing by an id from before it must send nothing.
 *
 * @param app - The application's renderer and query defaults.
 * @param assert - The gate's assertion collector.
 */
export async function secondWriteKeepsTheFirst(app: FrontendApp, assert: Assert): Promise<void> {
	interface Writes {
		handleRemoveWidget: (id: number) => void;
		handleSave: () => void;
	}
	const { useDashboardWidgets } = await loadFromFrontend<{
		useDashboardWidgets: (options: Record<string, unknown>) => Writes;
	}>('./src/hooks/dashboards/useDashboardWidgets.ts');
	let nextId = 20;
	const ranges: unknown[] = [];
	const sent = stubWrites(({ widgets }) => ({
		id: DASHBOARD_ID,
		name: 'Ops',
		widgets: widgets.map((widget) => {
			ranges.push((widget as { timeRange?: unknown }).timeRange);
			return { ...widget, id: nextId++ };
		}),
	}));
	const key = ['dashboard', DASHBOARD_ID];
	const client = app.makeClient();
	client.setQueryData(key, {
		data: { id: DASHBOARD_ID, widgets: [{ id: 1 }, { id: 2, timeRange: '90d' }] },
	});
	const writes = (): Writes => {
		const { data: dashboard } = client.getQueryData(key) as { data: object };
		const options = { dashboard, dashboardId: DASHBOARD_ID, dashboardName: 'Ops' };
		const layout = { layoutMap: new Map(), onSaveSuccess: () => undefined };
		return app.runHook(client, () => useDashboardWidgets({ ...options, ...layout }));
	};

	writes().handleRemoveWidget(1);
	await Bun.sleep(20);
	writes().handleSave();
	await Bun.sleep(20);
	const counts = sent.map((body) => body.widgets.length).join();
	assert(counts === '1,1', `a second write brought a removed widget back; it sent ${counts}`);
	// The API refuses a range that isn't on the list, so an old one is saved as the default.
	assert(ranges.join() === '6h,6h', `a widget with an old time range sent ${ranges.join()}`);
	writes().handleRemoveWidget(2);
	await Bun.sleep(20);
	assert(sent.length === 2, 'removing a widget by an id from before a save must send nothing');
}

/**
 * A link that was just created is live, whatever a slower read from before it goes on to say.
 *
 * @param app - The application's renderer and query defaults.
 * @param assert - The gate's assertion collector.
 */
export async function shareAnswerWins(app: FrontendApp, assert: Assert): Promise<void> {
	const { useDashboardShare } = await loadFromFrontend<{
		useDashboardShare: (options: Record<string, unknown>) => { share: () => void };
	}>('./src/hooks/dashboards/useDashboardShare.ts');
	const shareExpiresAt = '2027-01-24T12:00:00.000Z';
	stubWrites(() => ({ shareExpiresAt, shareToken: 'abc' }));
	const key = ['dashboard-share', DASHBOARD_ID];
	const client = app.makeClient();
	const inactive = { data: { expiresAt: null, isActive: false } };
	const slowRead = client.prefetchQuery({
		queryFn: () => Bun.sleep(60).then(() => inactive),
		queryKey: key,
	});
	const urls: string[] = [];
	const options = { dashboardId: DASHBOARD_ID, enabled: true };
	const onShared = (url: string) => urls.push(url);
	app.runHook(client, () => useDashboardShare({ ...options, onShared })).share();
	await slowRead;
	await Bun.sleep(80);
	const held = JSON.stringify(client.getQueryData(key));
	const live = JSON.stringify({ data: { expiresAt: shareExpiresAt, isActive: true } });
	assert(urls.length === 1 && held === live, `a new share link was not live: ${held}`);
}
