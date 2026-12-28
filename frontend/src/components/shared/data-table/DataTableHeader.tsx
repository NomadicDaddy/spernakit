import type { ReactTable, RowData } from '@tanstack/react-table';
import type { RefObject } from 'react';

import { TableHeader, TableRow } from '@/components/ui/table';

import type { DataTableFeatures } from './features';
import type { StickyColumn } from './stickyColumns';

import { DataTableHeadCell } from './DataTableHeadCell';

/**
 * The table's heading rows, drawn anew with every change of the table: React Compiler is off here.
 * TanStack Table keeps its headings, rows and cells as the same objects while their state changes, so the
 * compiler would keep the old picture; `table` itself is a new object after every change.
 *
 * @param props - The table and what the headings need to line up with the body beneath
 */
function DataTableHeader<TData extends RowData>({
	endInset,
	headerRowRef,
	isVirtual,
	stickyColumns,
	table,
}: {
	/** Room the last heading leaves free, in pixels: a virtualized body's scroll bar. */
	endInset: number;
	headerRowRef: RefObject<HTMLTableRowElement | null>;
	isVirtual: boolean;
	/** Pinned columns keyed by column id. Empty when none opt in. */
	stickyColumns: Map<string, StickyColumn>;
	table: ReactTable<DataTableFeatures, TData>;
}) {
	'use no memo';

	const headerGroups = table.getHeaderGroups();
	return (
		<TableHeader>
			{headerGroups.map((headerGroup, groupIndex) => (
				<TableRow
					key={headerGroup.id}
					// The leaf row carries the pinned columns, so it is the row whose cell widths
					// the insets are measured from.
					ref={groupIndex === headerGroups.length - 1 ? headerRowRef : undefined}>
					{headerGroup.headers.map((header, index, headers) => (
						<DataTableHeadCell
							endInset={index === headers.length - 1 ? endInset : 0}
							header={header}
							isVirtual={isVirtual}
							key={header.id}
							sticky={stickyColumns.get(header.column.id)}
						/>
					))}
				</TableRow>
			))}
		</TableHeader>
	);
}

export { DataTableHeader };
