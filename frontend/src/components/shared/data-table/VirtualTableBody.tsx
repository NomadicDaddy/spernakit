import { type ReactTable, type Row, type RowData } from '@tanstack/react-table';
import { useVirtualizer } from '@tanstack/react-virtual';
import { type CSSProperties, useLayoutEffect } from 'react';

import { TableBody } from '@/components/ui/table';

import type { DataTableFeatures } from './features';
import type { DataTableEmpty, DataTableFailure } from './types';

import { DataTableEmptyRow } from './DataTableEmptyRow';
import { renderCell } from './renderCell';

/**
 * How wide a cell is: as its heading, which the browser laid out from the declared sizes and the
 * content. The last one takes what is left, so that the scroll bar costs only that column.
 *
 * @param headingWidth - The measured width of the column's heading; undefined before the first measure
 * @param isLast - Whether the cell ends the row
 * @returns The cell's flex sizing
 */
function cellSize(headingWidth: number | undefined, isLast: boolean): CSSProperties {
	if (headingWidth === undefined || isLast) return { flex: '1 1 0', minWidth: 0 };
	return { flex: `0 0 ${String(headingWidth)}px` };
}

/**
 * One row's cells, each as wide as its heading. React Compiler is off here, for the reason
 * `DataTableHeader` gives.
 */
function VirtualCells<TData extends RowData>({
	columnWidths,
	row,
}: {
	columnWidths: ReadonlyMap<string, number>;
	row: Row<DataTableFeatures, TData>;
}) {
	'use no memo';

	const cells = row.getVisibleCells();
	return (
		<>
			{cells.map((cell, index) => (
				<div
					className="px-2 text-sm"
					key={cell.id}
					role="cell"
					style={{
						...cellSize(columnWidths.get(cell.column.id), index === cells.length - 1),
						overflow: 'hidden',
						textOverflow: 'ellipsis',
						whiteSpace: 'nowrap',
					}}>
					{renderCell(cell.column.columnDef.cell, cell.getContext())}
				</div>
			))}
		</>
	);
}

/**
 * Virtualized table body that renders only visible rows.
 *
 * Pinned columns (`meta.sticky`, see `stickyColumns.ts`) are deliberately not honoured here. This
 * body replaces the table rows with absolutely-positioned flex rows inside its OWN vertical
 * scroller, so `position: sticky` in it would resolve against that container and not against the
 * horizontal table scroller a pinned column has to track. A virtualized table that needs pinning
 * needs the pinning done in the virtualizer, not bolted onto these divs.
 */
function VirtualTableBody<TData extends RowData>({
	colCount,
	columnWidths,
	containerHeight,
	containerRef,
	empty,
	failure,
	isFiltered,
	onClearFilters,
	onScrollBarWidth,
	overscan,
	rowHeight,
	table,
}: {
	colCount: number;
	/** The measured widths of the headings by column id. */
	columnWidths: ReadonlyMap<string, number>;
	containerHeight: number;
	containerRef: React.RefObject<HTMLDivElement | null>;
	empty: DataTableEmpty | undefined;
	failure: DataTableFailure | undefined;
	isFiltered: boolean;
	onClearFilters: () => void;
	/** Told how much room the vertical scroll bar takes, so that the last heading can leave it too. */
	onScrollBarWidth: (width: number) => void;
	overscan: number;
	rowHeight: number;
	table: ReactTable<DataTableFeatures, TData>;
}) {
	'use no memo';

	const { rows } = table.getRowModel();
	// eslint-disable-next-line react-hooks/incompatible-library -- @tanstack/react-virtual API is not React Compiler compatible
	const virtualizer = useVirtualizer({
		count: rows.length,
		estimateSize: () => rowHeight,
		getScrollElement: () => containerRef.current,
		overscan,
	});

	// After every change of the rows: the scroll bar comes and goes with them.
	useLayoutEffect(() => {
		const scroller = containerRef.current;
		onScrollBarWidth(scroller ? scroller.offsetWidth - scroller.clientWidth : 0);
	}, [containerHeight, containerRef, onScrollBarWidth, rowHeight, rows.length]);

	if (rows.length === 0) {
		return (
			<TableBody>
				<DataTableEmptyRow
					colSpan={colCount}
					empty={empty}
					failure={failure}
					isFiltered={isFiltered}
					onClearFilters={onClearFilters}
				/>
			</TableBody>
		);
	}

	return (
		<TableBody>
			<tr>
				<td colSpan={colCount} style={{ padding: 0 }}>
					<div
						aria-rowcount={rows.length}
						ref={containerRef}
						style={{
							height: containerHeight,
							overflowX: 'hidden',
							overflowY: 'auto',
						}}>
						<div
							style={{
								height: virtualizer.getTotalSize(),
								position: 'relative',
								width: '100%',
							}}>
							{virtualizer.getVirtualItems().map((virtualRow) => {
								const row = rows[virtualRow.index];
								if (!row) return null;
								return (
									<div
										aria-rowindex={virtualRow.index + 1}
										className="flex items-center border-b"
										data-index={virtualRow.index}
										data-state={row.getIsSelected() ? 'selected' : undefined}
										key={row.id}
										ref={virtualizer.measureElement}
										role="row"
										style={{
											height: rowHeight,
											left: 0,
											position: 'absolute',
											top: 0,
											transform: `translateY(${virtualRow.start}px)`,
											width: '100%',
										}}>
										<VirtualCells columnWidths={columnWidths} row={row} />
									</div>
								);
							})}
						</div>
					</div>
				</td>
			</tr>
		</TableBody>
	);
}

export { VirtualTableBody };
