# workspace/

Workspace management UI components.

## Components

### WorkspaceSwitcher

Dropdown for switching between the current user's workspaces. Displayed in the Sidebar and the TopBar. Returns `null` when the user has one workspace or none.

```tsx
import { WorkspaceSwitcher } from '@/components/workspace/WorkspaceSwitcher';

<WorkspaceSwitcher presentation="full" />;
```

#### Props

| Prop           | Values                      | What it does                                                                                                             |
| -------------- | --------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `presentation` | `'full' \| 'bar' \| 'icon'` | Fills its width, takes only what the name needs, or leaves out the name. The sidebar passes `icon` when it is collapsed. |

## Dependencies

- `@/hooks/useWorkspace` - workspace list, active workspace, and switch handler
- `@/components/ui` - DropdownMenu, Button primitives

## Related

- [layout/Sidebar](../layout/) - hosts the workspace switcher
- Backend workspace API - `GET /api/v1/workspaces`. Switching sends no request of its own: `useWorkspace` stores the choice and reads the pages' data again.
