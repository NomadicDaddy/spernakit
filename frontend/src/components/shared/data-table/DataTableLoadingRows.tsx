import { Skeleton } from '@/components/ui/skeleton';
import { TableCell, TableRow } from '@/components/ui/table';

const PLACEHOLDER_ROWS = [0, 1, 2, 3, 4];

/** What a table shows in place of its rows while they load. */
function DataTableLoadingRows({ colSpan }: { colSpan: number }) {
	return PLACEHOLDER_ROWS.map((row) => (
		<TableRow className="hover:bg-transparent" key={row}>
			<TableCell colSpan={colSpan}>
				<Skeleton className="h-6 w-full" />
			</TableCell>
		</TableRow>
	));
}

export { DataTableLoadingRows };
