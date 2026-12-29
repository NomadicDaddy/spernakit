import { CircleAlert, Lock } from 'lucide-react';

import { ApiError } from '@/api/apiError';
import { Button } from '@/components/ui/button';

import { EmptyState } from './EmptyState';

interface LoadFailedProps {
	className?: string;
	/** Why it failed, if the page knows: a refusal gets words and a way out of its own. */
	error?: Error | null;
	/** One below the heading this is under. */
	headingLevel?: 'h2' | 'h3' | 'h4';
	/** Clears the page's filters; offered when the server refused the request as it was written. */
	onClearFilters?: (() => void) | undefined;
	onRetry: () => void;
	variant?: 'compact' | 'default';
	/** What is missing, as it reads after "Couldn't load": "your notifications". */
	what: string;
}

/** The words for a failure: a refusal for want of access is final, a refused filter can be cleared. */
function explain(error: Error | null | undefined, canClear: boolean) {
	const status = error instanceof ApiError ? error.status : undefined;
	if (status === 403) {
		return {
			clearsFilters: false,
			description: 'Ask an administrator if you need it.',
			icon: Lock,
			lead: "You don't have access to",
		};
	}
	if (status === 400 && canClear) {
		return {
			button: 'Clear filters',
			clearsFilters: true,
			description: 'A filter in the address may no longer be valid.',
			icon: CircleAlert,
			lead: "Couldn't load",
		};
	}
	return {
		button: 'Try again',
		clearsFilters: false,
		description: 'If it keeps happening, check your connection or ask an administrator.',
		icon: CircleAlert,
		lead: "Couldn't load",
	};
}

/**
 * Stands in for content whose request failed, so that a failure never reads as "nothing here".
 * For a query that sets `throwOnError: false`, or for a refusal, which never reaches the error
 * boundary; any other failed query does.
 */
function LoadFailed({
	className = '',
	error,
	headingLevel = 'h2',
	onClearFilters,
	onRetry,
	variant = 'default',
	what,
}: LoadFailedProps) {
	const words = explain(error, onClearFilters !== undefined);
	return (
		<div role="alert">
			<EmptyState
				action={
					words.button && (
						<Button
							onClick={words.clearsFilters ? onClearFilters : onRetry}
							variant="outline">
							{words.button}
						</Button>
					)
				}
				className={className}
				description={words.description}
				headingLevel={headingLevel}
				icon={words.icon}
				title={`${words.lead} ${what}`}
				variant={variant}
			/>
		</div>
	);
}

export { LoadFailed };
