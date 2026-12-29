# ui/

Primitive UI components from [shadcn/ui](https://ui.shadcn.com/) (New York style). These are accessible, composable building blocks based on Radix UI primitives and styled with Tailwind CSS.

Their immutable upstream revision, MIT notice, included-path inventory, and local-modification
policy live in [`licenses/vendored-materials.json`](../../../../licenses/vendored-materials.json).
The license gate fails when a generated primitive has not been added to that record.

## Available Components

| Component        | File                | Based On              |
| ---------------- | ------------------- | --------------------- |
| Alert            | `alert.tsx`         | -                     |
| AlertDialog      | `alert-dialog.tsx`  | Radix AlertDialog     |
| Avatar           | `avatar.tsx`        | Radix Avatar          |
| Badge            | `badge.tsx`         | -                     |
| Button           | `button.tsx`        | -                     |
| Card             | `card.tsx`          | -                     |
| Checkbox         | `checkbox.tsx`      | Radix Checkbox        |
| Command          | `command.tsx`       | cmdk                  |
| Dialog           | `dialog.tsx`        | Radix Dialog          |
| DropdownMenu     | `dropdown-menu.tsx` | Radix DropdownMenu    |
| Input            | `input.tsx`         | -                     |
| Label            | `label.tsx`         | Radix Label           |
| Popover          | `popover.tsx`       | Radix Popover         |
| Progress         | `progress.tsx`      | Radix Progress        |
| Select           | `select.tsx`        | Radix Select          |
| Separator        | `separator.tsx`     | Radix Separator       |
| Sheet            | `sheet.tsx`         | Radix Dialog (drawer) |
| Skeleton         | `skeleton.tsx`      | -                     |
| Switch           | `switch.tsx`        | Radix Switch          |
| Table            | `table.tsx`         | -                     |
| Tabs             | `tabs.tsx`          | Radix Tabs            |
| Textarea         | `textarea.tsx`      | -                     |
| Toaster (Sonner) | `sonner.tsx`        | sonner                |
| Tooltip          | `tooltip.tsx`       | Radix Tooltip         |

## Imports

Import each primitive from its own file; there is no barrel:

```tsx
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
```

## Adding New Components

Use the shadcn CLI to add components:

```bash
bunx shadcn@latest add <component-name>
```

The project uses the **New York** style variant. Components are installed into this directory and can be customized freely after installation.

## Theming

Theme tokens are CSS custom properties in [`frontend/src/tailwind.css`](../../tailwind.css), in its `@theme inline` block. Components use them through Tailwind utility classes such as `bg-primary` and `text-muted-foreground`.
