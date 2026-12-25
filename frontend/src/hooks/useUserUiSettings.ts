import { useQuery } from '@tanstack/react-query';

import { getUserUiSettings } from '@/api/userSettings';
import { useAuthStore } from '@/stores/authStore';

/** The signed-in user's UI settings, with the application's defaults filled in by the server. */
function useUserUiSettings() {
	const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
	return useQuery({
		enabled: isAuthenticated,
		// The first page waits for the answer or an error, offline too.
		networkMode: 'always',
		queryFn: getUserUiSettings,
		queryKey: ['user-ui-settings'],
		select: (response) => response.data,
		throwOnError: false,
	});
}

export { useUserUiSettings };
