import type { ReactNode } from 'react';
import type { AppFeaturesDefaults } from 'spernakit-shared';

import type { UserRole } from '@/types/roles';

import { commandPaletteRoutes } from '@/routes/commandPaletteRoutes';

import { getVisibleNavItems, navItems } from './navConfig';

interface PalettePage {
	icon: ReactNode;
	label: string;
	path: string;
}

/**
 * The pages the command palette offers: what the navigation shows, then the settings and profile tabs.
 *
 * @param appFeatures - The application's flags; while they are unknown, no page that depends on one
 *   is offered.
 * @param canAccess - Whether the user's role is high enough.
 */
function getPalettePages(
	appFeatures: AppFeaturesDefaults | undefined,
	canAccess: (requiredRole: undefined | UserRole) => boolean,
): PalettePage[] {
	const visible = appFeatures
		? getVisibleNavItems(canAccess, appFeatures)
		: navItems.filter((item) => !item.featureFlag && canAccess(item.minRole));
	return [
		...visible.map(({ icon, label, to }) => ({ icon, label, path: to })),
		...commandPaletteRoutes.filter((route) => canAccess(route.minRole)),
	];
}

export { getPalettePages };
