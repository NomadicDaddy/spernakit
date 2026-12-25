import type { ReactNode } from 'react';

import { useState } from 'react';

import { Dialog } from '@/components/ui/dialog';
import { useFreshOnOpen } from '@/hooks/useFreshOnOpen';

import { ConfirmAlertDialog } from './ConfirmAlertDialog';

interface DraftDialogProps {
	children: ReactNode;
	/** Whether something was typed that closing would throw away. */
	isDirty: boolean;
	isOpen: boolean;
	onClose: () => void;
}

/**
 * A dialog holding a form that asks before it throws away what was typed.
 *
 * Escape, a click outside, the corner button and any `DialogClose` inside all close through here.
 * The parent closing it, after a save, does not ask.
 */
function DraftDialog({ children, isDirty, isOpen, onClose }: DraftDialogProps) {
	const [isAsking, setIsAsking] = useState(false);
	useFreshOnOpen(isOpen, () => setIsAsking(false));

	return (
		<Dialog
			onOpenChange={(open) => {
				if (open) return;
				if (isDirty) setIsAsking(true);
				else onClose();
			}}
			open={isOpen}>
			{children}
			<ConfirmAlertDialog
				cancelText="Keep editing"
				confirmText="Discard changes"
				description="What you typed has not been saved. Closing this dialog discards it."
				isOpen={isOpen && isAsking}
				onConfirm={onClose}
				onOpenChange={setIsAsking}
				title="Discard changes?"
				variant="destructive"
			/>
		</Dialog>
	);
}

export { DraftDialog };
