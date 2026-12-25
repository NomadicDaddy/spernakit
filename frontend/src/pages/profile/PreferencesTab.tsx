import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';

import {
	getNotificationPreferences,
	type NotificationPreferences as NotificationPrefs,
	updateNotificationPreferences,
} from '@/api/notifications';
import { getUserUiSettings, updateUserUiSettings, type UserUiSettings } from '@/api/userSettings';
import { syncUiSettingsToStores } from '@/hooks/useSyncUiSettings';
import { useLayoutStore } from '@/stores/layoutStore';
import { useSidebarStore } from '@/stores/sidebarStore';
import { useThemeStore } from '@/stores/themeStore';

import { DisplayPreferences } from './DisplayPreferences';
import { LayoutPreferences } from './LayoutPreferences';
import { NotificationPreferences } from './NotificationPreferences';
import { ThemePreferences } from './ThemePreferences';

const PREFERENCES_KEY = ['notification-preferences'];
const UI_SETTINGS_KEY = ['user-ui-settings'];

function PreferencesTab() {
	const queryClient = useQueryClient();
	const themeMode = useThemeStore((s) => s.mode);
	const setThemeMode = useThemeStore((s) => s.setMode);
	const appTheme = useThemeStore((s) => s.appTheme);
	const setAppTheme = useThemeStore((s) => s.setAppTheme);
	const setSidebarCollapsed = useSidebarStore((s) => s.setCollapsed);
	const layoutMode = useLayoutStore((s) => s.layoutMode);
	const setLayoutMode = useLayoutStore((s) => s.setLayoutMode);
	const containerWidth = useLayoutStore((s) => s.containerWidth);
	const setContainerWidth = useLayoutStore((s) => s.setContainerWidth);
	const setDensity = useLayoutStore((s) => s.setDensity);
	const setItemsPerPage = useLayoutStore((s) => s.setItemsPerPage);

	const { data: prefsData, isLoading: prefsLoading } = useQuery({
		queryFn: getNotificationPreferences,
		queryKey: PREFERENCES_KEY,
	});

	const { data: uiSettingsData, isLoading: uiSettingsLoading } = useQuery({
		queryFn: getUserUiSettings,
		queryKey: UI_SETTINGS_KEY,
	});

	/*
	 * Both saves put the server's answer into the cache, after stopping any read that started before
	 * them. The next change builds on that entry, so it can't bring back the value from before.
	 */
	const updatePrefsMutation = useMutation({
		mutationFn: updateNotificationPreferences,
		onSuccess: async (data) => {
			await queryClient.cancelQueries({ queryKey: PREFERENCES_KEY });
			queryClient.setQueryData(PREFERENCES_KEY, data);
			toast.success('Notification preferences updated');
		},
	});

	const uiSetters = {
		setAppTheme,
		setContainerWidth,
		setDensity,
		setItemsPerPage,
		setLayoutMode,
		setSidebarCollapsed,
		setThemeMode,
	};

	const updateUiSettingsMutation = useMutation({
		mutationFn: updateUserUiSettings,
		onSuccess: async (data) => {
			await queryClient.cancelQueries({ queryKey: UI_SETTINGS_KEY });
			queryClient.setQueryData(UI_SETTINGS_KEY, data);
			syncUiSettingsToStores(data.data, uiSetters);
			toast.success('UI preferences updated');
		},
	});

	const preferences = prefsData?.data;
	const uiSettings = uiSettingsData?.data;
	const uiSettingsPending = uiSettingsLoading || updateUiSettingsMutation.isPending;

	function handleToggle(key: keyof NotificationPrefs, checked: boolean) {
		if (!preferences) return;
		updatePrefsMutation.mutate({
			...preferences,
			[key]: checked,
		});
	}

	function handleUiSettingChange<K extends keyof UserUiSettings>(
		key: K,
		value: UserUiSettings[K],
	) {
		if (!uiSettings) return;
		updateUiSettingsMutation.mutate({ [key]: value });
	}

	return (
		<div className="space-y-6">
			{/*
			 * The commit model, said out loud. This tab is four form cards with labels, selects and
			 * toggles and no submit control anywhere — nothing on screen told the reader the
			 * controls apply on interaction. The sibling tab one click away in the same rail wears
			 * the identical Card idiom under the identical header and does end in "Save Changes",
			 * so two adjacent surfaces carried opposite commit models in the same costume. Because
			 * this page is the form-card exemplar, a surface copying it could not tell which of the
			 * two conventions it was copying. One muted line in the treatment PageHeader's own lead
			 * uses, above the first card, makes the divergence deliberate instead of invisible.
			 */}
			<p className="text-sm text-muted-foreground">
				Changes on this tab apply as soon as you make them.
			</p>

			<ThemePreferences
				appTheme={appTheme}
				disabled={uiSettingsPending}
				onAppThemeChange={(theme) => handleUiSettingChange('appTheme', theme)}
				onThemeModeChange={(mode) => handleUiSettingChange('theme', mode)}
				themeMode={themeMode}
			/>

			<LayoutPreferences
				handlers={{
					onContainerWidthChange: (width) =>
						handleUiSettingChange('containerWidth', width),
					onLayoutModeChange: (mode) => handleUiSettingChange('layoutMode', mode),
					onSidebarCollapsedChange: (collapsed) =>
						handleUiSettingChange('sidebarCollapsed', collapsed),
				}}
				settings={{
					containerWidth,
					disabled: uiSettingsPending,
					layoutMode,
					sidebarCollapsed: uiSettings?.sidebarCollapsed ?? false,
				}}
			/>

			<DisplayPreferences
				disabled={uiSettingsPending}
				onChange={handleUiSettingChange}
				uiSettings={uiSettings}
			/>

			<NotificationPreferences
				disabled={updatePrefsMutation.isPending}
				isLoading={prefsLoading}
				onToggle={handleToggle}
				preferences={preferences}
			/>
		</div>
	);
}

export { PreferencesTab };
