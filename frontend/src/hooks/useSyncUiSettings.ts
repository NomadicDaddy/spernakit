import { useEffect } from 'react';

import type { UserUiSettings } from '@/api/userSettings';
import type { AppTheme } from '@/lib/themes';

import { useUserUiSettings } from '@/hooks/useUserUiSettings';
import { useAuthStore } from '@/stores/authStore';
import { useLayoutStore } from '@/stores/layoutStore';
import { useSidebarStore } from '@/stores/sidebarStore';
import { useThemeStore } from '@/stores/themeStore';

/** Apply UI settings from the backend to the corresponding frontend stores. */
function syncUiSettingsToStores(settings: UserUiSettings): void {
	const theme = useThemeStore.getState();
	const layout = useLayoutStore.getState();
	if (settings.theme !== undefined) theme.setMode(settings.theme);
	if (settings.appTheme !== undefined) theme.setAppTheme(settings.appTheme as AppTheme);
	if (settings.layoutMode !== undefined) layout.setLayoutMode(settings.layoutMode);
	if (settings.containerWidth !== undefined) layout.setContainerWidth(settings.containerWidth);
	if (settings.density !== undefined) layout.setDensity(settings.density);
	if (settings.itemsPerPage !== undefined) layout.setItemsPerPage(settings.itemsPerPage);
	if (settings.sidebarCollapsed !== undefined)
		useSidebarStore.getState().setCollapsed(settings.sidebarCollapsed);
}

/**
 * Sync backend UI settings to frontend stores on initial page load.
 * This ensures DB settings take precedence over localStorage before user visits Preferences.
 */
function useSyncUiSettings() {
	const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
	const { data: uiSettings, dataUpdatedAt } = useUserUiSettings();

	useEffect(() => {
		if (isAuthenticated && uiSettings) syncUiSettingsToStores(uiSettings);
		// Depend on dataUpdatedAt (primitive) instead of uiSettings (object) to avoid
		// re-running when refetch returns structurally identical data.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [isAuthenticated, dataUpdatedAt]);
}

export { syncUiSettingsToStores, useSyncUiSettings };
