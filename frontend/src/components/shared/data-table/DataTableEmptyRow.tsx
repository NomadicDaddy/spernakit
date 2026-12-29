import { Inbox, SearchX } from 'lucide-react';

import { EmptyState } from '@/components/shared/EmptyState';
import { LoadFailed } from '@/components/shared/LoadFailed';
import { Button } from '@/components/ui/button';
import { TableCell, TableRow } from '@/components/ui/table';

import type { DataTableEmpty, DataTableFailure } from './types';

/** The table shell already draws the border and the ground. */
const plain = { className: 'border-0 bg-transparent' };

/** Whether there is nothing, or nothing that the filter lets through: they need opposite answers. */
function NothingHere({
	empty,
	headingLevel,
	isFiltered,
	onClearFilters,
}: {
	empty: DataTableEmpty | undefined;
	headingLevel: 'h2' | 'h3' | 'h4';
	isFiltered: boolean;
	onClearFilters: () => void;
}) {
	if (isFiltered) {
		return (
			<EmptyState
				{...plain}
				action={
					<Button onClick={onClearFilters} size="sm" variant="outline">
						Clear filters
					</Button>
				}
				description="No rows match the filters currently applied. Clear them to see the full list."
				headingLevel={headingLevel}
				icon={SearchX}
				title="No matching rows"
			/>
		);
	}
	return (
		<EmptyState
			{...plain}
			description={empty?.description ?? 'There is nothing to show here yet.'}
			headingLevel={headingLevel}
			icon={empty?.icon ?? Inbox}
			title={empty?.title ?? 'Nothing here yet'}
			{...(empty?.action ? { action: empty.action } : {})}
		/>
	);
}

/**
 * The row a table shows when it has none.
 *
 * It replaces `<td class="h-24 text-center">No results.</td>` — a bare text node with no icon, no
 * action and, more importantly, no answer to the question the user actually has. "No results"
 * reads the same whether the table is empty because nothing has been created yet or because the
 * filter three controls away matches nothing, and those need opposite responses: create something,
 * or clear the filter. Four surfaces were reported for this independently, which is why it lives in
 * `DataTable` and not in any of them.
 *
 * Rows that couldn't be loaded are a third case, and come first: neither of those texts is true then.
 *
 * `EmptyState`'s dashed border and tinted panel are stripped here: the table shell already draws a
 * bordered card around this cell, and the default treatment nested one box inside another.
 */
function DataTableEmptyRow({
	colSpan,
	empty,
	failure,
	isFiltered,
	onClearFilters,
}: {
	colSpan: number;
	empty: DataTableEmpty | undefined;
	failure: DataTableFailure | undefined;
	isFiltered: boolean;
	onClearFilters: () => void;
}) {
	// `h2` sits correctly under a PageHeader's `h1`, which is what most DataTable pages give it.
	// The settings tabs that put a SectionHeader above the table pass `h3` instead.
	const headingLevel = empty?.headingLevel ?? 'h2';

	return (
		<TableRow className="hover:bg-transparent">
			<TableCell className="p-0" colSpan={colSpan}>
				{/*
				 * As wide as what one sees, not as the table. On a phone the table is wider than the
				 * screen, and a text centered in it ran out of view on the right.
				 */}
				<div className="sticky left-0 w-[100cqw] whitespace-normal">
					{failure ? (
						<LoadFailed
							{...failure}
							{...plain}
							headingLevel={headingLevel}
							onClearFilters={isFiltered ? onClearFilters : undefined}
						/>
					) : (
						<NothingHere
							empty={empty}
							headingLevel={headingLevel}
							isFiltered={isFiltered}
							onClearFilters={onClearFilters}
						/>
					)}
				</div>
			</TableCell>
		</TableRow>
	);
}

export { DataTableEmptyRow };
