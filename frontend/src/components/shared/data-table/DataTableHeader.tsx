import type { HeaderGroup, RowData } from '@tanstack/react-table';
import type { RefObject } from 'react';

import { TableHeader, TableRow } from '@/components/ui/table';

import type { DataTableFeatures } from './features';
import type { StickyColumn } from './stickyColumns';

import { DataTableHeadCell } from './DataTableHeadCell';

/**
 * The table's heading rows.
 *
 * @param props - The heading groups and what they need to line up with the body beneath
 */
function DataTableHeader<TData extends RowData>({
	endInset,
	headerGroups,
	headerRowRef,
	isVirtual,
	stickyColumns,
}: {
	/** Room the last heading leaves free, in pixels: a virtualized body's scroll bar. */
	endInset: number;
	headerGroups: HeaderGroup<DataTableFeatures, TData>[];
	headerRowRef: RefObject<HTMLTableRowElement | null>;
	isVirtual: boolean;
	/** Pinned columns keyed by column id. Empty when none opt in. */
	stickyColumns: Map<string, StickyColumn>;
}) {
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
