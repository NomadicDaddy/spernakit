import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import type { PaginatedResponse, User } from '@/api/types';
import type { CreateUserInput, UpdateUserInput } from '@/api/users';

import { ApiError } from '@/api/apiError';
import { getSafeErrorMessage } from '@/api/errorHandling';
import {
	bulkDeleteUsers,
	bulkUpdateUserRoles,
	createUser,
	deleteUser,
	listUsers,
	resendVerification,
	unlockUser,
	updateUser,
} from '@/api/users';
import { lazyToast } from '@/lib/lazyToast';
import { getLoadFailure, LIST_SAYS_SO } from '@/lib/loadFailure';
import { bulkCallbacks, stdCallbacks } from '@/lib/mutationHelpers';

export function useUsers(page: number, limit: number, search: string, roleFilter: string) {
	const queryClient = useQueryClient();

	const queryParams: Record<string, string> = { limit: String(limit), page: String(page) };
	if (search) queryParams.search = search;
	if (roleFilter) queryParams.role = roleFilter;

	const { data, error, isLoading, refetch } = useQuery<PaginatedResponse<User>>({
		meta: LIST_SAYS_SO,
		// Page, limit, search and role are all in the key, so without this every one of
		// them empties `data` and drops UsersTab back to its skeleton, unmounting the
		// table and taking the row selection with it. Holding the previous rows keeps a
		// page-size change from discarding a selection the user is still working with.
		placeholderData: keepPreviousData,
		queryFn: () => listUsers(queryParams),
		queryKey: ['users', page, limit, search, roleFilter],
	});

	const cb = (success: string, error: string) =>
		stdCallbacks(queryClient, {
			errorMessage: error,
			invalidateKeys: [['users']],
			successMessage: success,
		});

	const createMutation = useMutation({
		mutationFn: (input: CreateUserInput) => createUser(input),
		...cb('User created', 'Failed to create user. Check the input fields and try again.'),
	});

	const updateMutation = useMutation({
		mutationFn: ({ id, input }: { id: number; input: UpdateUserInput }) =>
			updateUser(id, input),
		...cb('User updated', 'Failed to update user. Review the changes and try again.'),
	});

	const deleteMutation = useMutation({
		mutationFn: (id: number) => deleteUser(id),
		...cb('User deleted', 'Failed to delete user. Refresh the list and try again.'),
	});

	const unlockMutation = useMutation({
		mutationFn: (id: number) => unlockUser(id),
		...cb('Account unlocked', 'Failed to unlock account. Refresh the page and try again.'),
	});

	const resendFailed = 'Failed to send the verification email. Try again later.';
	const resendVerificationMutation = useMutation({
		mutationFn: (id: number) => resendVerification(id),
		...cb('Verification email sent', resendFailed),
		// A 400 says why nothing was sent, such as mail not being configured, so its text is shown.
		onError: (err: Error) => {
			const refused = err instanceof ApiError && err.status === 400;
			lazyToast.error(refused ? err.message : getSafeErrorMessage(err, resendFailed));
		},
	});

	const bulkDeleteMutation = useMutation({
		mutationFn: (ids: number[]) => bulkDeleteUsers(ids),
		...bulkCallbacks(queryClient, {
			action: 'Deleted',
			errorMessage: 'Failed to delete users',
			invalidateKeys: [['users']],
			itemLabel: 'users',
		}),
	});

	const bulkRoleMutation = useMutation({
		mutationFn: (updates: { id: number; role: string }[]) => bulkUpdateUserRoles(updates),
		...bulkCallbacks(queryClient, {
			action: 'Updated',
			errorMessage: 'Failed to update roles',
			invalidateKeys: [['users']],
			itemLabel: 'user roles',
		}),
	});

	return {
		bulkDeleteMutation,
		bulkRoleMutation,
		createMutation,
		data,
		deleteMutation,
		failure: getLoadFailure({ data, error, refetch }),
		isLoading,
		resendVerificationMutation,
		unlockMutation,
		updateMutation,
	};
}
