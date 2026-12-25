import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useDeferredValue, useState } from 'react';

import { listUsers } from '@/api/users';

const USERS_PER_PAGE = 20;

/** One page of accounts at a time, with a search that covers all of them. */
function useUserSearch() {
	const [search, setSearch] = useState('');
	const [page, setPage] = useState(1);
	const term = useDeferredValue(search.trim());

	const { data, isError, isFetching, isPlaceholderData, refetch } = useQuery({
		meta: { showsOwnError: true },
		placeholderData: keepPreviousData,
		queryFn: () =>
			listUsers({
				limit: String(USERS_PER_PAGE),
				page: String(page),
				...(term === '' ? {} : { search: term }),
			}),
		queryKey: ['users', 'activity', { limit: USERS_PER_PAGE, page, search: term }],
		throwOnError: false,
	});

	return {
		hasFailed: isError && data === undefined,
		isFetching,
		/** The list still shows another page or search than the one asked for. */
		isOutdated: isPlaceholderData || term !== search.trim(),
		page,
		pageCount: Math.max(1, Math.ceil((data?.total ?? 0) / USERS_PER_PAGE)),
		retry: () => void refetch(),
		search,
		setPage,
		setSearch: (value: string) => {
			setSearch(value);
			setPage(1);
		},
		users: data?.data ?? [],
	};
}

export { useUserSearch };
