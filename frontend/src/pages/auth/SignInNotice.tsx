import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';

/** Why somebody stands before the sign-in page without having asked for it. */
const NOTICES = {
	/*
	 * `handleSessionExpired` (api/tokenRefresh.ts) sends a user here with `?expired=1` when their
	 * token refresh failed while they held a session — as opposed to a cold anonymous 401, which
	 * lands on a bare /login. Without a word a user thrown out mid-task would see a sign-in screen
	 * indistinguishable from one they navigated to deliberately.
	 */
	expired: {
		text: 'You were signed out because your session could no longer be renewed. Sign in again to continue where you left off.',
		title: 'Your session expired',
	},
	/* The backup page sends whoever restored a database here: every sign-in ended with it. */
	restored: {
		text: 'Everybody was signed out. Sign in with an account from the restored backup, and restart the app so that scheduled tasks use its settings.',
		title: 'Database restored',
	},
} as const;

function SignInNotice({ searchParams }: { searchParams: URLSearchParams }) {
	const reason = (['restored', 'expired'] as const).find((key) => searchParams.get(key) === '1');
	if (!reason) return null;
	return (
		<Alert className="mb-4">
			<AlertTitle>{NOTICES[reason].title}</AlertTitle>
			<AlertDescription>{NOTICES[reason].text}</AlertDescription>
		</Alert>
	);
}

export { SignInNotice };
