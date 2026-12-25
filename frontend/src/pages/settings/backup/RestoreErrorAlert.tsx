import { CircleAlert } from 'lucide-react';
import { type RefObject, useEffect } from 'react';

import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { scrollIntoViewWithin } from '@/lib/scrollIntoViewWithin';

import type { RestoreError } from './restoreError';

interface RestoreErrorAlertProps {
	alertRef: RefObject<HTMLDivElement | null>;
	error: RestoreError;
}

/** The restore starts from a row below this alert, so it brings itself into view and takes focus. */
export function RestoreErrorAlert({ alertRef, error }: RestoreErrorAlertProps) {
	useEffect(() => {
		const alert = alertRef.current;
		if (!alert) return;
		alert.focus({ preventScroll: true });
		scrollIntoViewWithin(alert, { offset: 16 });
	}, [alertRef]);

	return (
		<Alert ref={alertRef} tabIndex={-1} variant="destructive">
			<CircleAlert aria-hidden="true" className="size-4" />
			<AlertTitle>{error.title}</AlertTitle>
			<AlertDescription>
				<p className="wrap-anywhere">{error.text}</p>
			</AlertDescription>
		</Alert>
	);
}
