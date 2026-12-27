import { useActionState, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router';

import { resetPassword } from '@/api/auth';
import { getSafeErrorMessage } from '@/api/errorHandling';
import { AuthFooterLink } from '@/components/auth/AuthFooterLink';
import { AuthFormError } from '@/components/auth/AuthFormError';
import { AuthPageLayout } from '@/components/auth/AuthPageLayout';
import { AuthStatusMessage } from '@/components/auth/AuthStatusMessage';
import { Spinner } from '@/components/shared/Spinner';
import { Button } from '@/components/ui/button';
import { CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { usePasswordPolicy } from '@/hooks/usePasswordPolicy';
import { keepFormFields } from '@/lib/keepFormFields';
import { lazyToast } from '@/lib/lazyToast';
import { getFormString } from '@/lib/utils';
import { PASSWORD_MIN_LENGTH, validatePasswordMatch } from '@/lib/validation';

type ResetConfirmState = {
	error: null | string;
	/** The input the error is about; null when it is about the request. */
	field: 'confirmPassword' | 'password' | null;
	success: boolean;
};

/** A field's message in a live region that is always on the page, so a screen reader announces it. */
function FieldMessage({ id, message }: { id: string; message: null | string }) {
	return (
		<div aria-live="polite">
			{message ? (
				<p className="mt-2 text-sm text-destructive" id={id}>
					{message}
				</p>
			) : null}
		</div>
	);
}

/** Password reset confirmation page that accepts a new password via a token-validated link. */
function ResetPasswordConfirmPage() {
	const [searchParams] = useSearchParams();
	const [token] = useState(() => searchParams.get('token') ?? '');
	const { requireSpecialCharacter } = usePasswordPolicy();
	const passwordRef = useRef<HTMLInputElement>(null);
	const confirmRef = useRef<HTMLInputElement>(null);

	// Strip token from URL to minimize exposure in browser history and Referer headers
	useEffect(() => {
		const url = new URL(window.location.href);
		if (url.searchParams.has('token')) {
			url.searchParams.delete('token');
			window.history.replaceState(null, '', url.pathname + url.search);
		}
	}, []);

	const [state, submitAction, isPending] = useActionState<ResetConfirmState, FormData>(
		async (_prevState, formData) => {
			const password = getFormString(formData, 'password');
			const confirmPassword = getFormString(formData, 'confirmPassword');

			const passwordError = validatePasswordMatch(password, confirmPassword, {
				requireSpecialCharacter,
			});
			if (passwordError) {
				const field = password === confirmPassword ? 'password' : 'confirmPassword';
				(field === 'password' ? passwordRef : confirmRef).current?.focus();
				return { error: passwordError, field, success: false };
			}

			try {
				await resetPassword({ confirmPassword, password, token });
				lazyToast.success('Password reset successfully');
				return { error: null, field: null, success: true };
			} catch (err) {
				const message = getSafeErrorMessage(err, 'Reset failed');
				return { error: message, field: null, success: false };
			}
		},
		{ error: null, field: null, success: false },
	);

	if (!token) {
		return (
			<AuthStatusMessage
				description="This password reset link is invalid or has expired."
				linkText="Request a new password reset link"
				linkTo="/forgot-password"
				secondaryLink={{ text: 'Back to login', to: '/login' }}
				title="Invalid Link"
			/>
		);
	}

	if (state.success) {
		return (
			<AuthStatusMessage
				description="Your password has been reset successfully."
				linkText="Sign in with your new password"
				linkTo="/login"
				title="Password Reset"
			/>
		);
	}

	const errorFor = (field: ResetConfirmState['field']) =>
		!isPending && state.field === field ? state.error : null;
	const passwordError = errorFor('password');
	const confirmError = errorFor('confirmPassword');

	return (
		<AuthPageLayout description="Enter your new password below." title="Set New Password">
			<CardContent>
				<form className="space-y-4" onSubmit={keepFormFields(submitAction)}>
					<div>
						<Label className="mb-2" htmlFor="password">
							New Password
						</Label>
						<Input
							aria-describedby={passwordError ? 'password-error' : undefined}
							autoComplete="new-password"
							id="password"
							minLength={PASSWORD_MIN_LENGTH}
							name="password"
							placeholder="Create a strong password…"
							ref={passwordRef}
							required
							type="password"
							{...(passwordError ? { 'aria-invalid': true } : {})}
						/>
						<FieldMessage id="password-error" message={passwordError} />
					</div>
					<div>
						<Label className="mb-2" htmlFor="confirm-password">
							Confirm Password
						</Label>
						<Input
							aria-describedby={confirmError ? 'confirm-password-error' : undefined}
							autoComplete="new-password"
							id="confirm-password"
							minLength={PASSWORD_MIN_LENGTH}
							name="confirmPassword"
							placeholder="Retype your new password…"
							ref={confirmRef}
							required
							type="password"
							{...(confirmError ? { 'aria-invalid': true } : {})}
						/>
						<FieldMessage id="confirm-password-error" message={confirmError} />
					</div>
					<Button className="w-full" disabled={isPending} type="submit">
						{isPending && <Spinner size={16} />}
						{isPending ? 'Resetting…' : 'Reset Password'}
					</Button>
					<AuthFormError error={errorFor(null)} isPending={isPending} />
				</form>
				<AuthFooterLink linkText="Back to login" to="/login" />
			</CardContent>
		</AuthPageLayout>
	);
}

export { ResetPasswordConfirmPage };
