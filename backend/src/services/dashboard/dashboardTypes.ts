import type { SQL } from 'drizzle-orm';
import type { MetricType, WidgetTimeRange, WidgetType } from 'spernakit-shared';

import { and, eq, isNull, or } from 'drizzle-orm';

import { getDb } from '../../db/index.ts';
import { dashboardConfigs, dashboardWidgets } from '../../db/schema/dashboards.ts';
import { logger } from '../../utils/logger.ts';

/** Maximum widgets per dashboard — safety cap for unbounded queries. */
export const MAX_WIDGETS_PER_DASHBOARD = 100;

interface DashboardConfig {
	createdAt: Date;
	id: number;
	name: string;
	shareExpiresAt: Date | null;
	shareToken: null | string;
	updatedAt: Date;
	userId: number;
	workspaceId: null | number;
}

interface DashboardWidget {
	col: number;
	dashboardId: number;
	height: number;
	id: number;
	metricType: MetricType;
	options: null | Record<string, unknown>;
	refreshInterval: number;
	row: number;
	timeRange: string;
	title: string;
	widgetType: WidgetType;
	width: number;
}

interface DashboardWithWidgets extends DashboardConfig {
	widgets: DashboardWidget[];
}

/**
 * Fetch active (non-deleted) widgets for a dashboard.
 *
 * @param dashboardId - Dashboard ID
 * @returns Array of active widgets
 */
function getWidgetsForDashboard(dashboardId: number): DashboardWidget[] {
	try {
		const db = getDb();
		return db
			.select()
			.from(dashboardWidgets)
			.where(
				and(
					eq(dashboardWidgets.dashboardId, dashboardId),
					eq(dashboardWidgets.isDeleted, false),
				),
			)
			.limit(MAX_WIDGETS_PER_DASHBOARD)
			.all() as DashboardWidget[];
	} catch (err) {
		logger.error({ dashboardId, err }, 'Failed to fetch widgets for dashboard');
		throw err;
	}
}

interface WidgetInput {
	col: number;
	height: number;
	metricType: MetricType;
	options?: Record<string, unknown>;
	refreshInterval?: number;
	row: number;
	timeRange?: WidgetTimeRange;
	title: string;
	widgetType: WidgetType;
	width: number;
}

interface DashboardExport {
	name: string;
	version: 1;
	widgets: WidgetInput[];
}

/** Per-widget-type defaults for the factory function. */
const WIDGET_DEFAULTS: Record<
	WidgetType,
	{ defaultHeight: number; defaultMetricType?: MetricType; defaultWidth: number }
> = {
	alert_list: { defaultHeight: 3, defaultMetricType: 'system_alerts', defaultWidth: 6 },
	bar_chart: { defaultHeight: 3, defaultWidth: 6 },
	gauge: { defaultHeight: 2, defaultWidth: 3 },
	health_status: { defaultHeight: 2, defaultMetricType: 'health_status', defaultWidth: 4 },
	line_chart: { defaultHeight: 3, defaultWidth: 6 },
	stat_card: { defaultHeight: 2, defaultWidth: 3 },
	table: { defaultHeight: 4, defaultWidth: 6 },
};

interface CreateWidgetProps {
	col: number;
	metricType?: MetricType;
	row: number;
	timeRange?: WidgetTimeRange;
	title: string;
	width?: number;
}

function createWidget(type: WidgetType, props: CreateWidgetProps): WidgetInput {
	const defaults = WIDGET_DEFAULTS[type];
	return {
		col: props.col,
		height: defaults.defaultHeight,
		metricType: (props.metricType ?? defaults.defaultMetricType) as MetricType,
		row: props.row,
		...(props.timeRange ? { timeRange: props.timeRange } : {}),
		title: props.title,
		widgetType: type,
		width: props.width ?? defaults.defaultWidth,
	};
}

/**
 * Map widget inputs to Drizzle insert values for a dashboard.
 * @param widgets
 * @param dashboardId
 * @param userId - The user creating the widgets (for audit trail)
 * @returns Array of Drizzle insert values.
 */
function mapWidgetInputsToValues(
	widgets: WidgetInput[],
	dashboardId: number,
	userId: number,
): (typeof dashboardWidgets.$inferInsert)[] {
	return widgets.map((w) => ({
		col: w.col,
		createdBy: userId,
		dashboardId,
		height: w.height,
		metricType: w.metricType,
		options: w.options ?? null,
		refreshInterval: w.refreshInterval ?? 60,
		row: w.row,
		timeRange: w.timeRange ?? '6h',
		title: w.title,
		updatedBy: userId,
		widgetType: w.widgetType,
		width: w.width,
	}));
}

/**
 * Find a non-deleted dashboard owned by a user, optionally scoped to an active workspace.
 *
 * Scoping rules:
 * - When workspaceId is a number, the dashboard must belong to that workspace (strict match).
 * - When workspaceId is null (SYSOP cross-workspace view or explicitly unscoped call),
 *   no workspace filter is applied.
 *
 * @param dashboardId
 * @param userId
 * @param workspaceId - Active workspace context, or null for cross-workspace (SYSOP)
 * @returns The dashboard config or undefined if not found.
 */
/**
 * The workspace predicate every owner-scoped dashboard query shares.
 *
 * A `workspace_id` of NULL means *global*: that is what `importDashboard` and `createFromTemplate`
 * document when they accept `null` as the destination workspace. A bare `eq(workspaceId, active)`
 * never matches NULL in SQL, so those global rows were invisible from every workspace — the list
 * returned nothing while the record existed, and the detail route answered 404 for a dashboard the
 * same user owned. Because the frontend attaches `X-Workspace-ID` to every request as soon as a
 * workspace is selected, there was no way back to the row from inside the product at all. Matching
 * NULL alongside the active workspace restores the documented meaning of the column.
 *
 * @param workspaceId - Active workspace context, or null for the cross-workspace (SYSOP) view
 * @returns A condition to AND into the query, or `undefined` when the query is unscoped
 */
function workspaceScope(workspaceId: null | number): SQL | undefined {
	if (workspaceId === null) return undefined;

	return or(eq(dashboardConfigs.workspaceId, workspaceId), isNull(dashboardConfigs.workspaceId));
}

function findOwnedDashboard(
	dashboardId: number,
	userId: number,
	workspaceId: null | number = null,
): DashboardConfig | undefined {
	const db = getDb();
	const conditions = [
		eq(dashboardConfigs.id, dashboardId),
		eq(dashboardConfigs.userId, userId),
		eq(dashboardConfigs.isDeleted, false),
	];
	const scope = workspaceScope(workspaceId);
	if (scope) {
		conditions.push(scope);
	}
	return db
		.select()
		.from(dashboardConfigs)
		.where(and(...conditions))
		.get() as DashboardConfig | undefined;
}

export type {
	DashboardConfig,
	DashboardExport,
	DashboardWidget,
	DashboardWithWidgets,
	WidgetInput,
};
export {
	createWidget,
	findOwnedDashboard,
	getWidgetsForDashboard,
	mapWidgetInputsToValues,
	workspaceScope,
};
