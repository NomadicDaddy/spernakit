import { CircleAlert } from 'lucide-react';

import { Button } from '@/components/ui/button';

import { EmptyState } from './EmptyState';

interface LoadFailedProps {
	onRetry: () => void;
	/** What is missing, as it reads after "Couldn't load": "your notifications". */
	what: string;
}

/**
 * Stands in for content whose request failed, so that a failure never reads as "nothing here".
 * For a query that sets `throwOnError: false`; any other failed query reaches the error boundary.
 */
function LoadFailed({ onRetry, what }: LoadFailedProps) {
	return (
		<EmptyState
			action={
				<Button onClick={onRetry} variant="outline">
					Try again
				</Button>
			}
			description="If it keeps happening, check your connection or ask an administrator."
			icon={CircleAlert}
			title={`Couldn't load ${what}`}
		/>
	);
}

export { LoadFailed };
