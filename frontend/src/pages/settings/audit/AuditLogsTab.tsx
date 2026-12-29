import { useQuery } from '@tanstack/react-query';
import { ScrollText, Search } from 'lucide-react';
import { useEffect, useEffectEvent, useState } from 'react';

import type { AuditLog, PaginatedResponse } from '@/api/types';

import { listAuditLogs } from '@/api/audit';
import { DataTable } from '@/components/shared/data-table/DataTable';
import { SectionHeader } from '@/components/shared/SectionHeader';
import { Input } from '@/components/ui/input';
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from '@/components/ui/select';
import { detailsId, useAuditColumns } from '@/hooks/settings/useAuditColumns';
import { useUrlFilters } from '@/hooks/useUrlFilters';
import { useUrlSorting } from '@/hooks/useUrlSorting';
import { getLoadFailure, LIST_SAYS_SO } from '@/lib/loadFailure';
import { useWorkspaceStore } from '@/stores/workspaceStore';

import { AuditLogDetails } from './AuditLogDetails';

/** Same window `useProfile` uses for its username check — one typing pause, app-wide. */
const SEARCH_DEBOUNCE_MS = 400;

/**
 * The methods worth faceting by. The backend filters `action` with a LIKE, and every action is
 * stored as `METHOD /path`, so the trailing space is what keeps `DELETE ` from also matching a
 * path segment that happens to read `…/delete`.
 */
const METHOD_FILTERS = ['DELETE', 'PATCH', 'POST', 'PUT'];

/**
 * The two halves of the outcome the writer already records.
 *
 * The log kept every rejected request and offered no way to ask for them, so the question an audit
 * log exists to answer — has anyone been failing to get in — could only be answered by reading the
 * whole table. Server-side like the method filter, so it narrows the result set rather than a page.
 */
const OUTCOME_FILTERS = [
	{ label: 'Failed', value: 'failed' },
	{ label: 'Succeeded', value: 'succeeded' },
];

function AuditLogsTab() {
	const { getFilter, limit, page, setFilter, setFilters, setLimit, setPage } = useUrlFilters();
	const search = getFilter('search');
	const method = getFilter('method');
	const outcome = getFilter('outcome');
	const [searchInput, setSearchInput] = useState(search);
	const [expandedRow, setExpandedRow] = useState<null | number>(null);
	const activeWorkspaceId = useWorkspaceStore((s) => s.activeWorkspaceId);

	/*
	 * Typing filters the table. It used to take a click: the field did nothing on change, Enter or
	 * a Search button committed it, and a second Clear button appeared beside them once a term was
	 * live — three controls for one filter, on the only search field in the app that did not filter
	 * as you type. The URL param is still the source of truth, so a filtered view stays linkable.
	 *
	 * An effect event, because `setFilter` holds the URL of the render that made it: a method picked
	 * while the timer ran would be undone by the older one.
	 */
	const commitSearch = useEffectEvent(() => setFilter('search', searchInput));
	useEffect(() => {
		if (searchInput === search) return;
		const timer = setTimeout(() => commitSearch(), SEARCH_DEBOUNCE_MS);
		return () => {
			clearTimeout(timer);
		};
	}, [searchInput, search]);

	// Newest first, which is what the API does when asked for nothing — so the Timestamp header
	// arrives already marked descending rather than reading as unordered.
	const { onSortingChange, sortBy, sortDir, sorting } = useUrlSorting('createdAt');

	const { data, error, isLoading, refetch } = useQuery<PaginatedResponse<AuditLog>>({
		enabled: activeWorkspaceId !== null,
		meta: LIST_SAYS_SO,
		queryFn: () =>
			listAuditLogs({
				limit: String(limit),
				page: String(page),
				sortBy,
				sortDir,
				...(method ? { action: `${method} ` } : {}),
				...(outcome ? { outcome } : {}),
				...(search ? { search } : {}),
			}),
		queryKey: [
			'audit-logs',
			activeWorkspaceId,
			page,
			limit,
			search,
			method,
			outcome,
			sortBy,
			sortDir,
		],
	});

	const failure = getLoadFailure({ data, error, refetch });

	const columns = useAuditColumns({ expandedRow, setExpandedRow });

	return (
		<div className="space-y-6">
			<SectionHeader description="View and search system activity logs." title="Audit Logs" />

			<DataTable
				columns={columns}
				data={data?.data ?? []}
				empty={{
					description:
						'Activity is recorded here as users act on this workspace. Nothing has been logged yet.',
					// The SectionHeader above the table owns the h2.
					headingLevel: 'h3',
					icon: ScrollText,
					// Both filters go to the server, so TanStack's own filter state stays empty
					// and the table would otherwise call a filtered-to-nothing log "empty".
					isFiltered: search !== '' || method !== '' || outcome !== '',
					// One navigation, not two — see the warning on `setFilter`. The debounced
					// input is cleared too, or it would re-commit the term it still holds.
					onClearFilters: () => {
						setSearchInput('');
						setFilters((params) => {
							params.delete('search');
							params.delete('method');
							params.delete('outcome');
							params.delete('page');
						});
					},
					title: 'No audit entries yet',
				}}
				failure={failure && { ...failure, what: 'the audit log' }}
				isLoading={isLoading}
				pagination={{
					limit,
					onPageChange: setPage,
					onPageSizeChange: setLimit,
					onSortingChange,
					page,
					sorting,
					total: data?.total ?? 0,
				}}
				renderExpandedRow={(log) =>
					log.id === expandedRow && (
						<AuditLogDetails details={log.details} id={detailsId(log.id)} />
					)
				}
				toolbar={
					/*
					 * `flex-1` is load-bearing on a wrapping wrapper. Chrome sizes a
					 * `flex-wrap: wrap` container's max-content to its largest item rather than
					 * the sum of them, so without the grow this wrapper measured 389px — the
					 * width of the search box alone — and dropped the method Select onto a second
					 * toolbar row at 2560. The search box inside is `flex: 1 1 0%`, so it has no
					 * width of its own either and reaches its `max-w-sm` cap only through the
					 * slack this grow hands it.
					 */
					<div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
						<div className="relative max-w-sm min-w-52 flex-1">
							<Search
								aria-hidden="true"
								className="absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
							/>
							<Input
								aria-label="Search audit logs"
								autoComplete="off"
								className="pl-9"
								onChange={(e) => setSearchInput(e.target.value)}
								placeholder="Search actions, resources…"
								value={searchInput}
							/>
						</div>
						{/*
						 * The Action column is the one that tells rows apart and the method badge
						 * is the first thing the eye lands on in it, but there was no way to ask
						 * for just the deletes — the only filter was free text over the whole
						 * record. Server-side, so it narrows the result set rather than the page.
						 */}
						<Select
							onValueChange={(value) => {
								setFilter('method', value === 'all' ? '' : value);
							}}
							value={method || 'all'}>
							<SelectTrigger aria-label="Filter by method" className="w-[140px]">
								<SelectValue placeholder="All methods" />
							</SelectTrigger>
							<SelectContent>
								<SelectItem value="all">All methods</SelectItem>
								{METHOD_FILTERS.map((value) => (
									<SelectItem key={value} value={value}>
										{value}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
						<Select
							onValueChange={(value) => {
								setFilter('outcome', value === 'all' ? '' : value);
							}}
							value={outcome || 'all'}>
							<SelectTrigger aria-label="Filter by outcome" className="w-[150px]">
								<SelectValue placeholder="All outcomes" />
							</SelectTrigger>
							<SelectContent>
								<SelectItem value="all">All outcomes</SelectItem>
								{OUTCOME_FILTERS.map((item) => (
									<SelectItem key={item.value} value={item.value}>
										{item.label}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
					</div>
				}
			/>
		</div>
	);
}

export { AuditLogsTab };
