import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';

import type { DataResponse, UserRole } from '@/api/types';

import { apiClient } from '@/api/client';
import { STALE_TIME_SHORT } from '@/lib/queryConfig';
import { validateUsername } from '@/lib/validation';

interface ProfileUser {
	email: string;
	id: number;
	role: UserRole;
	username: string;
}

const USERNAME_DEBOUNCE_MS = 400;

export type { ProfileUser };

export function useProfile() {
	return useQuery({
		queryFn: () => apiClient.get<DataResponse<ProfileUser>>('/auth/me'),
		queryKey: ['profile'],
	});
}

export type UsernameStatus = 'available' | 'checking' | 'idle' | 'invalid' | 'taken';

/**
 * Whether the username being typed can be taken.
 *
 * The answer always describes `value`: until the typing has paused and the server has answered for
 * exactly that name, the status is `checking`.
 *
 * @param currentUsername - The name the account has now, which needs no check.
 * @param value - What is in the field.
 * @returns The status for `value`; `idle` when there is nothing to check or the check failed.
 */
export function useUsernameCheck(currentUsername: string, value: string): UsernameStatus {
	const [debouncedValue, setDebouncedValue] = useState(value);
	const isChanged = value !== currentUsername && value.trim() !== '';
	const isValid = validateUsername(value) === null;
	const isSettled = value === debouncedValue;

	const { data, isError, isFetching } = useQuery({
		enabled: isChanged && isValid && isSettled,
		queryFn: () =>
			apiClient.get<DataResponse<{ available: boolean }>>(
				`/users/check-username/${encodeURIComponent(debouncedValue)}`,
			),
		queryKey: ['username-check', debouncedValue],
		retry: false,
		staleTime: STALE_TIME_SHORT,
		throwOnError: false,
	});

	useEffect(() => {
		const timer = setTimeout(() => setDebouncedValue(value), USERNAME_DEBOUNCE_MS);
		return () => clearTimeout(timer);
	}, [value]);

	if (!isChanged) return 'idle';
	if (!isValid) return 'invalid';
	if (!isSettled || isFetching) return 'checking';
	if (isError || !data) return 'idle';
	return data.data.available ? 'available' : 'taken';
}
