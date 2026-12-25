import { useMutation, useQueryClient } from '@tanstack/react-query';

import { deleteTableRow, insertRow, setSafeMode, updateRow } from '@/api/databaseAdmin';
import { stdCallbacks } from '@/lib/mutationHelpers';

/**
 * The Data Viewer's writes to one table. What a finished write closes is the caller's to say, per
 * call, because the operator can have moved on to another cell or table by then.
 *
 * @param tableName - The selected table.
 * @returns The row mutations and the Safe Mode switch.
 */
function useDataViewerMutations(tableName: string | undefined) {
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
		mutationFn: ({ column, rowId, value }: { column: string; rowId: number; value: unknown }) =>
			updateRow(tableName!, rowId, { [column]: value }),
		...dataCb('Row updated', 'Failed to update row'),
	});

	const deleteMutation = useMutation({
		mutationFn: (rowId: number) => deleteTableRow(tableName!, rowId),
		...dataCb('Row deleted', 'Failed to delete row'),
	});

	const insertMutation = useMutation({
		mutationFn: (values: Record<string, unknown>) => insertRow(tableName!, values),
		...dataCb('Row inserted', 'Failed to insert row'),
	});

	return { deleteMutation, insertMutation, safeModeToggle, updateMutation };
}

export { useDataViewerMutations };
