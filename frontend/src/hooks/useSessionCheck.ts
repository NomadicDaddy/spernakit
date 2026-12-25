import { useQuery } from '@tanstack/react-query';

import { useAuth } from '@/hooks/useAuth';
import { STALE_TIME_SHORT } from '@/lib/queryConfig';
import { useAuthStore } from '@/stores/authStore';

/**
 * Ask the server whether the stored session is still good.
 *
 * `hasFailed` means that nobody could say: the server gave no answer, or an error. The session may
 * well be fine, so the caller offers another try instead of the sign-in page.
 */
function useSessionCheck() {
	const { checkSession } = useAuth();
	const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
	const {
		data: isValid,
		isError,
		isLoading,
		refetch,
	} = useQuery({
		enabled: isAuthenticated,
		meta: { showsOwnError: true },
		// Offline, a request that waits would leave neither an answer nor an error.
		networkMode: 'always',
		queryFn: () => checkSession(),
		queryKey: ['session-check'],
		retry: false,
		staleTime: STALE_TIME_SHORT,
		throwOnError: false,
	});
	return {
		hasFailed: isError && isValid === undefined,
		isLoading,
		isValid,
		retry: () => void refetch(),
	};
}

export { useSessionCheck };
