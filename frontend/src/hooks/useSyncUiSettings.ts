import { useEffect } from 'react';

import type { UserUiSettings } from '@/api/userSettings';
import type { AppTheme } from '@/lib/themes';
import type { ContainerWidth, Density, LayoutMode } from '@/stores/layoutStore';
import type { ThemeMode } from '@/stores/themeStore';

import { useUserUiSettings } from '@/hooks/useUserUiSettings';
import { useAuthStore } from '@/stores/authStore';
import { useLayoutStore } from '@/stores/layoutStore';
import { useSidebarStore } from '@/stores/sidebarStore';
import { useThemeStore } from '@/stores/themeStore';

interface UiSettingsSetters {
	setAppTheme: (theme: AppTheme) => void;
	setContainerWidth: (width: ContainerWidth) => void;
	setDensity: (density: Density) => void;
	setItemsPerPage: (count: number) => void;
	setLayoutMode: (mode: LayoutMode) => void;
	setSidebarCollapsed: (collapsed: boolean) => void;
	setThemeMode: (mode: ThemeMode) => void;
}

/** Apply UI settings from the backend to the corresponding frontend stores. */
function syncUiSettingsToStores(settings: UserUiSettings, setters: UiSettingsSetters): void {
	if (settings.theme !== undefined) setters.setThemeMode(settings.theme);
	if (settings.appTheme !== undefined) setters.setAppTheme(settings.appTheme as AppTheme);
	if (settings.layoutMode !== undefined) setters.setLayoutMode(settings.layoutMode);
	if (settings.containerWidth !== undefined) setters.setContainerWidth(settings.containerWidth);
	if (settings.density !== undefined) setters.setDensity(settings.density);
	if (settings.itemsPerPage !== undefined) setters.setItemsPerPage(settings.itemsPerPage);
	if (settings.sidebarCollapsed !== undefined)
		setters.setSidebarCollapsed(settings.sidebarCollapsed);
}

/**
 * Sync backend UI settings to frontend stores on initial page load.
 * This ensures DB settings take precedence over localStorage before user visits Preferences.
 */
function useSyncUiSettings() {
	const isAuthenticated = useAuthStore((s) => s.isAuthenticated);

	const setThemeMode = useThemeStore((s) => s.setMode);
	const setAppTheme = useThemeStore((s) => s.setAppTheme);
	const setSidebarCollapsed = useSidebarStore((s) => s.setCollapsed);
	const setLayoutMode = useLayoutStore((s) => s.setLayoutMode);
	const setContainerWidth = useLayoutStore((s) => s.setContainerWidth);
	const setDensity = useLayoutStore((s) => s.setDensity);
	const setItemsPerPage = useLayoutStore((s) => s.setItemsPerPage);

	const { data: uiSettings, dataUpdatedAt } = useUserUiSettings();

	useEffect(() => {
		if (isAuthenticated && uiSettings) {
			syncUiSettingsToStores(uiSettings, {
				setAppTheme,
				setContainerWidth,
				setDensity,
				setItemsPerPage,
				setLayoutMode,
				setSidebarCollapsed,
				setThemeMode,
			});
		}
		// Depend on dataUpdatedAt (primitive) instead of uiSettings (object) to avoid
		// re-running when refetch returns structurally identical data.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [isAuthenticated, dataUpdatedAt]);
}

export { syncUiSettingsToStores, useSyncUiSettings };
export type { UiSettingsSetters };
