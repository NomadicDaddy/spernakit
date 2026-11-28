# dashboard-widgets/

Dashboard widget rendering system for custom monitoring dashboards.

## Components

### DashboardWidgetRenderer

Renders a single dashboard widget based on its `widgetType` and `metricType`. Dispatches to an internal sub-component for each widget type.

```tsx
import { DashboardWidgetRenderer } from './dashboard-widgets/DashboardWidgetRenderer';

<DashboardWidgetRenderer widget={widget} />;
```

#### Props

| Prop               | Type              | Description                                                                                       |
| ------------------ | ----------------- | ------------------------------------------------------------------------------------------------- |
| `widget`           | `DashboardWidget` | Widget configuration data                                                                         |
| `allowPrivateData` | `boolean`         | Defaults to `true`. The public shared view passes `false`, and every widget receives it from here |

#### Supported Widget Types

| Type            | Internal Component   | Description                          |
| --------------- | -------------------- | ------------------------------------ |
| `stat_card`     | `StatCardWidget`     | Single metric value with icon        |
| `gauge`         | `GaugeWidget`        | Percentage gauge with progress bar   |
| `line_chart`    | `LineChartWidget`    | Time-series line/area chart          |
| `bar_chart`     | `BarChartWidget`     | Vertical bar chart for metric trends |
| `health_status` | `HealthStatusWidget` | System health indicator              |
| `alert_list`    | `AlertListWidget`    | Unresolved health alerts (see below) |
| `table`         | `TableWidget`        | Tabular data display                 |

### AlertListWidget

Lists the unresolved alerts from the ADMIN-only `GET /health/history`, through the same
`['health-history']` query the /dashboard Active alerts card uses. One check, private data allowed in
this view and the viewer ADMIN or higher, decides both whether the query runs and what is drawn. A
public shared link, or a viewer below ADMIN, sees "Alerts are not shown in this view" and no alert
content, even when that query is already cached. "No active alerts" appears only after a successful
response with no unresolved alert; a failed request shows "Couldn't load alerts", and a request
still waiting shows the widget skeleton. `alertListState.ts` holds that decision, and
`bun run test:alert-list-widget` checks it through the renderer.

### Exported Constants

- **`METRIC_ICON`** - `Record<MetricType, LucideIcon>` mapping metric types to their display icons
- **`WIDGET_TYPE_ICON`** - `Record<WidgetType, LucideIcon>` mapping widget types to their display icons

### useWidgetData Hook (internal)

Fetches and transforms metric data for a widget using React Query. Configures refresh intervals and time ranges from the widget configuration.

## Dependencies

- `@/api/dashboards` - widget and metric types
- `@tanstack/react-query` - data fetching
- `recharts` - chart rendering (line, bar, area)
- `@/components/ui` - Card, Progress, Skeleton primitives

## Related

- [DashboardListPage](../) - dashboard CRUD
- [CustomDashboardPage](../) - drag-and-drop editor
- [SharedDashboardPage](../) - public share view
