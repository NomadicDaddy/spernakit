import { Building2, Check, ChevronsUpDown } from 'lucide-react';

import { Button } from '@/components/ui/button';
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useWorkspace } from '@/hooks/useWorkspace';
import { cn } from '@/lib/utils';

interface WorkspaceSwitcherProps {
	/**
	 * `full` fills the width it is given. `bar` takes only what the name needs, up to a limit, because
	 * it shares a row. `icon` leaves out the name, for a place too narrow to show it.
	 */
	presentation: 'bar' | 'full' | 'icon';
}

const TRIGGER_CLASSES = {
	bar: 'max-w-40',
	full: 'w-full',
	icon: 'w-full justify-center px-2',
};

/** Dropdown for switching between the user's available workspaces. */
function WorkspaceSwitcher({ presentation }: WorkspaceSwitcherProps) {
	const { activeWorkspace, activeWorkspaceId, switchWorkspace, workspaces } = useWorkspace();
	const name = activeWorkspace?.name ?? 'Select workspace';
	const isIcon = presentation === 'icon';

	if (workspaces.length <= 1) return null;

	return (
		<DropdownMenu>
			<DropdownMenuTrigger asChild>
				<Button
					aria-label={isIcon ? `Workspace: ${name}` : undefined}
					className={cn('justify-start gap-2', TRIGGER_CLASSES[presentation])}
					size="sm"
					variant="outline">
					<Building2 aria-hidden="true" className="size-4 shrink-0" />
					{!isIcon && (
						<>
							<span className="min-w-0 truncate">{name}</span>
							<ChevronsUpDown
								aria-hidden="true"
								className="ml-auto size-4 shrink-0 opacity-50"
							/>
						</>
					)}
				</Button>
			</DropdownMenuTrigger>
			<DropdownMenuContent align="start" className="w-56">
				{workspaces.map((ws) => (
					<DropdownMenuItem key={ws.id} onClick={() => switchWorkspace(ws.id)}>
						<Check
							aria-hidden="true"
							className={cn(
								'size-4',
								ws.id === activeWorkspaceId ? 'opacity-100' : 'opacity-0',
							)}
						/>
						<span className="min-w-0 truncate">{ws.name}</span>
					</DropdownMenuItem>
				))}
			</DropdownMenuContent>
		</DropdownMenu>
	);
}

export { WorkspaceSwitcher };
