import { useState } from 'react';

import { ConfirmAlertDialog } from '@/components/shared/ConfirmAlertDialog';
import { Spinner } from '@/components/shared/Spinner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

interface MfaCodeActionProps {
	buttonText: string;
	buttonVariant?: 'default' | 'destructive';
	code: string;
	/** What the action takes away, asked before anything is sent. */
	confirm: { description: string; text: string; title: string };
	id: string;
	isPending: boolean;
	onCodeChange: (code: string) => void;
	onConfirm: () => void;
}

function MfaCodeField({
	code,
	id,
	onCodeChange,
}: Pick<MfaCodeActionProps, 'code' | 'id' | 'onCodeChange'>) {
	return (
		<div className="flex-1 space-y-1">
			<Label htmlFor={id}>Authenticator code</Label>
			<Input
				autoComplete="one-time-code"
				id={id}
				inputMode="numeric"
				maxLength={6}
				minLength={6}
				onChange={(e) => onCodeChange(e.target.value)}
				pattern="[0-9]{6}"
				placeholder="123456"
				value={code}
			/>
		</div>
	);
}

/**
 * An authenticator-code field with the button it unlocks. The code proves who is asking; it does
 * not say that they know what they are about to lose, so the button opens a confirmation first.
 */
function MfaCodeAction({
	buttonText,
	buttonVariant = 'default',
	code,
	confirm,
	id,
	isPending,
	onCodeChange,
	onConfirm,
}: MfaCodeActionProps) {
	const [confirming, setConfirming] = useState(false);

	return (
		<div className="flex max-w-xs items-end gap-2">
			<MfaCodeField code={code} id={id} onCodeChange={onCodeChange} />
			<Button
				disabled={code.length !== 6 || isPending}
				onClick={() => setConfirming(true)}
				type="button"
				variant={buttonVariant}>
				{isPending && <Spinner />}
				{buttonText}
			</Button>
			<ConfirmAlertDialog
				confirmText={confirm.text}
				description={confirm.description}
				isOpen={confirming}
				onConfirm={onConfirm}
				onOpenChange={setConfirming}
				title={confirm.title}
				variant="destructive"
			/>
		</div>
	);
}

export { MfaCodeAction };
