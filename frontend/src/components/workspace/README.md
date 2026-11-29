# workspace/

Workspace management UI components.

## Components

### WorkspaceSwitcher

Dropdown for switching between the current user's workspaces. Displayed in the Sidebar and the TopBar. It reads the collapsed state from `sidebarStore` and renders icon-only when the sidebar is collapsed. Returns `null` when the user has one workspace or none.

```tsx
import { WorkspaceSwitcher } from '@/components/workspace/WorkspaceSwitcher';

<WorkspaceSwitcher />;
```

#### Props

None. Collapsed state comes from `useSidebarStore`.

## Dependencies

- `@/hooks/useWorkspace` - workspace list, active workspace, and switch handler
- `@/components/ui` - DropdownMenu, Button primitives

## Related

- [layout/Sidebar](../layout/) - hosts the workspace switcher
- Backend workspace API - `GET /api/v1/workspaces`, `PUT /api/v1/workspaces/:id`
