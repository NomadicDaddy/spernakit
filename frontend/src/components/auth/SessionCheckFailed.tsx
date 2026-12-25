import { LoadFailed } from '@/components/shared/LoadFailed';

/** Fills the window when a stored session could not be checked, so nothing protected is shown. */
function SessionCheckFailed({ onRetry }: { onRetry: () => void }) {
	return (
		<main className="flex min-h-screen items-center justify-center p-4">
			<LoadFailed onRetry={onRetry} what="your account" />
		</main>
	);
}

export { SessionCheckFailed };
