import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { toast } from 'sonner';

import type { UserRole } from '@/types/roles';

import { generateApiKey } from '@/api/apiKeys';
import { getSafeErrorMessage } from '@/api/errorHandling';
import {
	API_KEY_SCOPE_LABELS,
	type ApiKeyCreateResponse,
	type ApiKeyScope,
	apiKeyScopesForRole,
} from '@/api/types';
import { Button } from '@/components/ui/button';
import {
	Dialog,
	DialogClose,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from '@/components/ui/select';

import { KeySecretDisplay } from './KeySecretDisplay';

interface CreateApiKeyDialogProps {
	onClose: () => void;
	open: boolean;
	/** The role of the key's owner, which decides the scopes on offer. */
	role: UserRole;
	userId: number;
}

function CreateApiKeyDialog({ onClose, open, role, userId }: CreateApiKeyDialogProps) {
	const queryClient = useQueryClient();
	const keyNameInputRef = useRef<HTMLInputElement>(null);

	const [keyName, setKeyName] = useState('');
	const [keyNameError, setKeyNameError] = useState<null | string>(null);
	const [keyScope, setKeyScope] = useState<ApiKeyScope>('read');
	const [createdResult, setCreatedResult] = useState<ApiKeyCreateResponse | null>(null);

	const createMutation = useMutation({
		mutationFn: () => generateApiKey(userId, { keyName, scope: keyScope }),
		// The server says why a name or one more key is refused.
		onError: (err) =>
			toast.error(getSafeErrorMessage(err, 'Failed to create API key. Please try again.')),
		onSuccess: (res) => {
			setCreatedResult(res.data);
			void queryClient.invalidateQueries({ queryKey: ['api-keys', userId] });
			toast.success('API key created');
		},
	});

	function handleCreate() {
		if (createMutation.isPending) return;
		if (!keyName.trim()) {
			setKeyNameError('Key name is required');
			keyNameInputRef.current?.focus();
			return;
		}
		setKeyNameError(null);
		createMutation.mutate();
	}

	function close() {
		setKeyName('');
		setKeyNameError(null);
		setKeyScope('read');
		setCreatedResult(null);
		onClose();
	}

	/*
	 * The answer is shown once and can't be fetched again, so Escape, a click outside and the corner
	 * button do nothing from the moment the key is asked for. Done is the way out.
	 */
	const isHeldOpen = createMutation.isPending || createdResult !== null;

	return (
		<Dialog
			onOpenChange={(isOpen) => {
				if (!isOpen && !isHeldOpen) close();
			}}
			open={open}>
			<DialogContent showCloseButton={!isHeldOpen}>
				<DialogHeader>
					<DialogTitle>
						{createdResult ? 'API Key Created' : 'Generate API Key'}
					</DialogTitle>
					<DialogDescription>
						{createdResult
							? 'Copy the key and secret below. They will not be shown again.'
							: 'Create a new API key for programmatic access.'}
					</DialogDescription>
				</DialogHeader>

				{createdResult ? (
					<KeySecretDisplay result={createdResult} />
				) : (
					<div className="space-y-4">
						<div className="space-y-2">
							<Label htmlFor="keyName">Key Name</Label>
							<Input
								aria-describedby={keyNameError ? 'keyName-error' : undefined}
								autoComplete="off"
								id="keyName"
								maxLength={100}
								onChange={(e) => {
									setKeyName(e.target.value);
									if (e.target.value.trim()) {
										setKeyNameError(null);
									}
								}}
								placeholder="e.g. Production API Key"
								ref={keyNameInputRef}
								required
								value={keyName}
								{...(keyNameError ? { 'aria-invalid': true } : {})}
							/>
							{keyNameError && (
								<p
									aria-live="polite"
									className="text-sm text-destructive"
									id="keyName-error">
									{keyNameError}
								</p>
							)}
						</div>
						<div className="space-y-2">
							<Label htmlFor="keyScope">Scope</Label>
							<Select
								onValueChange={(v) => setKeyScope(v as ApiKeyScope)}
								value={keyScope}>
								{/*
								 * Stacked dialog fields share one right edge. `SelectTrigger`
								 * defaults to `w-fit`, so this sat at 84px directly under a 462px
								 * Input — the form's right edge stepped in by 378px between field
								 * one and field two.
								 */}
								<SelectTrigger className="w-full" id="keyScope">
									<SelectValue />
								</SelectTrigger>
								<SelectContent>
									{apiKeyScopesForRole(role).map((scope) => (
										<SelectItem key={scope} value={scope}>
											{API_KEY_SCOPE_LABELS[scope]}
										</SelectItem>
									))}
								</SelectContent>
							</Select>
						</div>
					</div>
				)}

				<DialogFooter>
					{createdResult ? (
						<Button onClick={close}>Done</Button>
					) : (
						<>
							{/*
							 * A labelled way out, which every other creation dialog in the app has —
							 * AddWidgetDialog, FormInputDialog, MfaSetupDialog on the sibling
							 * Security tab, ResetPasswordDialog, CreateWorkspaceDialog. This footer
							 * held one button, so the only dismiss was the X in the corner. Not on
							 * the post-creation step, where the secret is shown once and "Cancel"
							 * would suggest it can be undone.
							 */}
							<DialogClose asChild>
								<Button disabled={createMutation.isPending} variant="outline">
									Cancel
								</Button>
							</DialogClose>
							<Button disabled={createMutation.isPending} onClick={handleCreate}>
								{createMutation.isPending ? 'Creating…' : 'Generate'}
							</Button>
						</>
					)}
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

export { CreateApiKeyDialog };
