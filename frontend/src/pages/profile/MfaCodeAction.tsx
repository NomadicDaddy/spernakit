import { type RefObject, useRef, useState } from 'react';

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
	/** Sends the code. Resolves to false when it was refused. */
	onConfirm: () => Promise<boolean>;
}

function MfaCodeField({
	code,
	id,
	inputRef,
	onCodeChange,
}: {
	inputRef: RefObject<HTMLInputElement | null>;
} & Pick<MfaCodeActionProps, 'code' | 'id' | 'onCodeChange'>) {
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
				ref={inputRef}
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
	const inputRef = useRef<HTMLInputElement>(null);

	async function send(): Promise<void> {
		if (await onConfirm()) return;
		// A refused code is no use again, and at its full length it blocks typing the next one.
		onCodeChange('');
		inputRef.current?.focus();
	}

	return (
		<div className="flex max-w-xs items-end gap-2">
			<MfaCodeField code={code} id={id} inputRef={inputRef} onCodeChange={onCodeChange} />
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
				onConfirm={() => void send()}
				onOpenChange={setConfirming}
				title={confirm.title}
				variant="destructive"
			/>
		</div>
	);
}

export { MfaCodeAction };
