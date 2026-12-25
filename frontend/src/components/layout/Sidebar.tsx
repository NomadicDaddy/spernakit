import { ChevronLeft, ChevronRight } from 'lucide-react';
import { NavLink, useLocation } from 'react-router';

import { Button } from '@/components/ui/button';
import { Separator } from '@/components/ui/separator';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { WorkspaceSwitcher } from '@/components/workspace/WorkspaceSwitcher';
import { useAppFeatures } from '@/hooks/useAppFeatures';
import { useAuthorization } from '@/hooks/useAuthorization';
import { cn } from '@/lib/utils';
import { preloadRoute } from '@/routes';
import { useSidebarStore } from '@/stores/sidebarStore';

import { getVisibleNavItems, isNavItemActive, navItems } from './navConfig';
import { SidebarBrand } from './SidebarBrand';

/**
 * Collapsible sidebar navigation rendered on `md+` viewports.
 *
 * Contains the workspace switcher, primary nav links, and a collapse toggle.
 * In collapsed mode nav links show icon-only with tooltips.
 * When the active workspace has a branding logo, it replaces the app name.
 */
function Sidebar() {
	const { pathname } = useLocation();
	const collapsed = useSidebarStore((s) => s.collapsed);
	const toggle = useSidebarStore((s) => s.toggle);
	const { hasMinRole } = useAuthorization();
	const { features: appFeatures } = useAppFeatures();

	// Fail-closed: show only non-feature-gated items when features are unavailable
	const visibleNavItems = appFeatures
		? getVisibleNavItems(hasMinRole, appFeatures)
		: navItems.filter(
				(item) => !item.featureFlag && (!item.minRole || hasMinRole(item.minRole)),
			);

	/*
	 * The shell is a plain container, deliberately: not `<aside>`, not `role="navigation"`, and not
	 * named. The `<nav>` below is the navigation landmark and carries the name. When this element
	 * was also `role="navigation" aria-label="Main navigation"`, a screen reader's landmark list
	 * held two identically-named navigations, one inside the other. `<aside>` on its own is no
	 * better here — it would leave a `complementary` landmark wrapping the app's *primary*
	 * navigation, which is the opposite of what complementary means.
	 */
	return (
		<div className="flex h-full w-full flex-col overflow-hidden border-r bg-background">
			{/* Logo / App Name */}
			<div className="flex h-14 items-center border-b px-4">
				<SidebarBrand collapsed={collapsed} />
			</div>

			{/* Workspace Switcher, which renders nothing for a member of one workspace */}
			<div className="border-b p-2 empty:hidden">
				<WorkspaceSwitcher presentation={collapsed ? 'icon' : 'full'} />
			</div>

			{/* Navigation */}
			<nav aria-label="Main navigation" className="flex-1 space-y-1 overflow-y-auto p-2">
				{visibleNavItems.map((item) => {
					// A string, not NavLink's function form: TooltipTrigger joins class names as text.
					const link = (
						<NavLink
							aria-label={collapsed ? item.label : undefined}
							className={cn(
								'flex items-center gap-3 rounded-md px-3 py-(--density-padding-y) text-sm font-medium transition-colors outline-none',
								'hover:bg-accent hover:text-accent-foreground',
								'focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2',
								isNavItemActive(pathname, item.to)
									? 'bg-accent text-accent-foreground'
									: 'text-muted-foreground',
								collapsed && 'justify-center px-2',
							)}
							key={item.to}
							onFocus={() => preloadRoute(item.to)}
							onMouseEnter={() => preloadRoute(item.to)}
							to={item.to}>
							{item.icon}
							{!collapsed && <span>{item.label}</span>}
						</NavLink>
					);

					if (collapsed) {
						return (
							<Tooltip key={item.to}>
								<TooltipTrigger asChild>{link}</TooltipTrigger>
								<TooltipContent side="right">{item.label}</TooltipContent>
							</Tooltip>
						);
					}

					return link;
				})}
			</nav>

			<Separator />

			{/* Version info (when expanded) */}
			{!collapsed && (
				<div className="px-4 py-2">
					<span className="text-xs text-muted-foreground">v{__APP_VERSION__}</span>
				</div>
			)}

			{/* Collapse toggle */}
			<div className="p-2">
				<Button
					aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
					className="w-full"
					onClick={toggle}
					size="sm"
					variant="ghost">
					{collapsed ? (
						<ChevronRight aria-hidden="true" className="size-4" />
					) : (
						<>
							<ChevronLeft aria-hidden="true" className="size-4" />
							<span className="ml-2">Collapse</span>
						</>
					)}
				</Button>
			</div>
		</div>
	);
}

export { Sidebar };
