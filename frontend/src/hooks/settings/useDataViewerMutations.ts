import { useMutation, useQueryClient } from '@tanstack/react-query';

import { deleteTableRow, insertRow, setSafeMode, updateRow } from '@/api/databaseAdmin';
import { stdCallbacks } from '@/lib/mutationHelpers';

interface CellWrite {
	column: string;
	rowId: number;
	tableName: string;
	value: unknown;
}

interface RowInsert {
	tableName: string;
	values: Record<string, unknown>;
}

/**
 * The Data Viewer's writes. Each one names its own table: TanStack holds a write made offline and
 * runs it with the latest render's function, so a table read from the hook could by then be another
 * one. What a finished write closes is the caller's to say, per call, because the operator can have
 * moved on to another cell or table.
 *
 * @returns The row mutations and the Safe Mode switch.
 */
function useDataViewerMutations() {
	const queryClient = useQueryClient();

	const safeModeToggle = useMutation({
		mutationFn: (enabled: boolean) => setSafeMode(enabled),
		...stdCallbacks(queryClient, {
			errorMessage: 'Failed to update safe mode',
			invalidateKeys: [['database-admin', 'safe-mode']],
			successMessage: 'Safe mode updated',
		}),
	});

	// Every table's rows, not only the selected one: a write can finish after the table was changed.
	const dataCb = (success: string, error: string) =>
		stdCallbacks(queryClient, {
			errorMessage: error,
			invalidateKeys: [
				['database-admin', 'data'],
				['database-admin', 'schema'],
			],
			successMessage: success,
		});

	const updateMutation = useMutation({
		mutationFn: ({ column, rowId, tableName, value }: CellWrite) =>
			updateRow(tableName, rowId, { [column]: value }),
		...dataCb('Row updated', 'Failed to update row'),
	});

	const deleteMutation = useMutation({
		mutationFn: ({ rowId, tableName }: { rowId: number; tableName: string }) =>
			deleteTableRow(tableName, rowId),
		...dataCb('Row deleted', 'Failed to delete row'),
	});

	const insertMutation = useMutation({
		mutationFn: ({ tableName, values }: RowInsert) => insertRow(tableName, values),
		...dataCb('Row inserted', 'Failed to insert row'),
	});

	return { deleteMutation, insertMutation, safeModeToggle, updateMutation };
}

export { useDataViewerMutations };
