import { useActionState, useRef, useState } from 'react';
import { Navigate, useLocation, useNavigate } from 'react-router';

import { ApiError } from '@/api/client';
import { getSafeErrorMessage } from '@/api/errorHandling';
import { verifyMfaChallenge, verifyMfaRecovery } from '@/api/mfa';
import { AuthFormError } from '@/components/auth/AuthFormError';
import { AuthPageLayout } from '@/components/auth/AuthPageLayout';
import { Spinner } from '@/components/shared/Spinner';
import { Button } from '@/components/ui/button';
import { CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useAuth } from '@/hooks/useAuth';
import { keepFormFields } from '@/lib/keepFormFields';
import { lazyToast } from '@/lib/lazyToast';
import { readMfaTokenTransport } from '@/lib/mfaTokenTransport';
import { getFormString } from '@/lib/utils';

type VerifyState = { error: null | string };

/** Why the sign-in was refused: too many tries, a recovery code, or what the error itself says. */
function refusalMessage(err: unknown, usedRecovery: boolean): string {
	if (err instanceof ApiError) {
		// Several limits answer 429 here, with different waits, and the challenge may run out meanwhile.
		if (err.status === 429) return 'Too many tries. Please wait a while, then sign in again.';
		if (usedRecovery && err.code === 'AUTH_MFA_INVALID_CODE') {
			return "That recovery code didn't work.";
		}
	}
	return getSafeErrorMessage(err, 'Verification failed');
}

function MfaVerifyPage() {
	const navigate = useNavigate();
	const location = useLocation();
	const { completeMfaLogin, isAuthenticated } = useAuth();
	const [useRecovery, setUseRecovery] = useState(false);
	const codeRef = useRef<HTMLInputElement>(null);

	const { fragmentToken, stateToken } = readMfaTokenTransport(location);
	const mfaToken = stateToken;

	const [state, submitAction, isPending] = useActionState<VerifyState, FormData>(
		async (_prev, formData) => {
			try {
				const userData = useRecovery
					? await verifyMfaRecovery(mfaToken, getFormString(formData, 'recoveryCode'))
					: await verifyMfaChallenge(mfaToken, getFormString(formData, 'code'));
				completeMfaLogin(userData);
				void navigate('/dashboard');
				return { error: null };
			} catch (err) {
				// Challenge token invalid/expired → send user back to login
				if (err instanceof ApiError && err.code === 'AUTH_MFA_TOKEN_INVALID') {
					lazyToast.error('Your MFA challenge expired. Please sign in again.');
					void navigate('/login', { replace: true });
					return { error: null };
				}
				const message = refusalMessage(err, useRecovery);
				lazyToast.error(message);
				// A refused code is no use again, and at its full length it blocks typing the next one.
				if (codeRef.current) {
					codeRef.current.value = '';
					codeRef.current.focus();
				}
				return { error: message };
			}
		},
		{ error: null },
	);

	if (isAuthenticated) {
		return <Navigate replace to="/dashboard" />;
	}
	if (fragmentToken) {
		return <Navigate replace state={{ mfaToken: fragmentToken }} to="/mfa-verify" />;
	}
	if (!mfaToken) {
		return <Navigate replace to="/login" />;
	}

	return (
		<AuthPageLayout
			description={
				useRecovery
					? 'Enter one of your saved recovery codes to sign in.'
					: 'Enter the 6-digit code from your authenticator app.'
			}
			title="Two-factor authentication">
			<CardContent>
				<form className="space-y-4" onSubmit={keepFormFields(submitAction)}>
					{useRecovery ? (
						<div className="space-y-2" key="recovery">
							<Label htmlFor="recoveryCode">Recovery code</Label>
							<Input
								autoComplete="one-time-code"
								id="recoveryCode"
								name="recoveryCode"
								placeholder="e.g. ABCD-EFGH…"
								required
								spellCheck={false}
								type="text"
							/>
						</div>
					) : (
						<div className="space-y-2" key="code">
							<Label htmlFor="code">Authenticator code</Label>
							<Input
								autoComplete="one-time-code"
								id="code"
								inputMode="numeric"
								maxLength={6}
								minLength={6}
								name="code"
								pattern="[0-9]{6}"
								placeholder="e.g. 123456…"
								ref={codeRef}
								required
								spellCheck={false}
								type="text"
							/>
						</div>
					)}
					<Button className="w-full" disabled={isPending} type="submit">
						{isPending && <Spinner />}
						{isPending ? 'Verifying…' : 'Verify'}
					</Button>
					<AuthFormError error={state.error} isPending={isPending} />
				</form>
				<div className="pt-4 text-center text-sm">
					<button
						className="text-primary hover:underline"
						onClick={() => setUseRecovery((v) => !v)}
						type="button">
						{useRecovery
							? 'Use authenticator code instead'
							: 'Use a recovery code instead'}
					</button>
				</div>
			</CardContent>
		</AuthPageLayout>
	);
}

export { MfaVerifyPage };
