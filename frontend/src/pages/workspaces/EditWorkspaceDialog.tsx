import { type FormEvent, useRef, useState } from 'react';

import type { Workspace } from '@/api/types';

import { DraftDialog } from '@/components/shared/DraftDialog';
import { Button } from '@/components/ui/button';
import {
	DialogClose,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from '@/components/ui/dialog';

import { WorkspaceFormFields } from './WorkspaceFormFields';

interface EditWorkspaceForm {
	description: string;
	name: string;
}

interface EditWorkspaceDialogProps {
	isOpen: boolean;
	isPending: boolean;
	onOpenChange: (open: boolean) => void;
	onUpdate: (form: EditWorkspaceForm) => void;
	workspace: undefined | Workspace;
}

export function EditWorkspaceDialog({
	isOpen,
	isPending,
	onOpenChange,
	onUpdate,
	workspace,
}: EditWorkspaceDialogProps) {
	const [form, setForm] = useState<EditWorkspaceForm>({
		description: '',
		name: '',
	});
	const nameInputRef = useRef<HTMLInputElement>(null);
	const [nameError, setNameError] = useState<null | string>(null);

	/*
	 * Seed the form for the workspace the dialog was opened for, once per opening.
	 *
	 * This used to read `if (workspace && form.name !== workspace.name)`, which is a guard that
	 * can never let go: `form.name` is the field being edited, so the first keystroke made the two
	 * differ and this block immediately typed the old name back. The Name input could not hold any
	 * value other than the workspace's current one, and Save then sent that unchanged name, which
	 * is why the save reported success and nothing appeared to happen. Description was not in the
	 * condition, so it accepted input, and the create dialog has no sync block at all, so its Name
	 * field worked. Four applications reported one or another face of this.
	 *
	 * The guard now compares against what it last seeded for, which is state nothing else writes,
	 * so typing cannot invalidate it. Closing records `null` without clearing the fields, so the
	 * dialog does not visibly blank out during its close animation, and reopening seeds again.
	 */
	const openFor = isOpen && workspace ? workspace.id : null;
	const [seededFor, setSeededFor] = useState<null | number>(null);
	if (openFor !== seededFor) {
		setSeededFor(openFor);
		if (workspace && openFor !== null) {
			setForm({ description: workspace.description ?? '', name: workspace.name });
			setNameError(null);
		}
	}

	const isDirty =
		form.name !== workspace?.name || form.description !== (workspace.description ?? '');

	const handleUpdate = (event: FormEvent) => {
		event.preventDefault();
		if (isPending) return;
		if (!form.name.trim()) {
			setNameError('Workspace name is required');
			nameInputRef.current?.focus();
			return;
		}
		onUpdate(form);
	};

	function handleFieldChange(field: string, value: string) {
		setForm((prev) => ({ ...prev, [field]: value }));
		if (field === 'name' && value.trim()) setNameError(null);
	}

	return (
		/* `Dialog`, not `AlertDialog` — see the note in CreateWorkspaceDialog. */
		<DraftDialog isDirty={isDirty} isOpen={isOpen} onClose={() => onOpenChange(false)}>
			<DialogContent>
				<DialogHeader>
					<DialogTitle>Edit Workspace</DialogTitle>
					{/* Visible, and without the `py-4` that doubled the content grid's seams — see
					    the same two corrections in CreateWorkspaceDialog. */}
					<DialogDescription>
						Update this workspace&apos;s name and description.
					</DialogDescription>
				</DialogHeader>
				<form className="grid gap-4" noValidate onSubmit={handleUpdate}>
					<div className="space-y-4">
						<WorkspaceFormFields
							description={form.description}
							idPrefix="edit-workspace"
							name={form.name}
							nameInputRef={nameInputRef}
							onFieldChange={handleFieldChange}
							{...(nameError ? { nameError } : {})}
						/>
					</div>
					<DialogFooter>
						<DialogClose asChild>
							<Button type="button" variant="outline">
								Cancel
							</Button>
						</DialogClose>
						{/*
						 * A plain Button where AlertDialogAction used to sit, and the reason this dialog
						 * wants one: Action closes on click, which is the wrong moment. `onUpdate` in
						 * WorkspaceFormDialogs closes on the update's success instead, so a save that
						 * fails leaves this form open with what the user typed still in it.
						 */}
						<Button disabled={isPending} type="submit">
							Save Changes
						</Button>
					</DialogFooter>
				</form>
			</DialogContent>
		</DraftDialog>
	);
}
