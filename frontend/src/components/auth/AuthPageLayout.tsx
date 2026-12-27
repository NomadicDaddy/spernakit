import type { ReactNode } from 'react';

import { BackendUnreachableBanner } from '@/components/shared/BackendUnreachableBanner';
import { Card, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';

interface AuthPageLayoutProps {
	children: ReactNode;
	description?: ReactNode;
	title: ReactNode;
}

function AuthPageLayout({ children, description, title }: AuthPageLayoutProps) {
	return (
		<div
			className="relative flex min-h-screen items-center justify-center overflow-hidden bg-background px-4"
			data-auth-page>
			{/* Ambient brand wash: two blurred radial blobs behind the card. */}
			<div
				aria-hidden="true"
				className="pointer-events-none absolute -top-40 -left-40 size-[32rem] rounded-full opacity-40 blur-3xl"
				style={{ background: 'var(--brand-gradient)' }}
			/>
			<div
				aria-hidden="true"
				className="pointer-events-none absolute -right-40 -bottom-40 size-[32rem] rounded-full opacity-30 blur-3xl"
				style={{ background: 'var(--brand-gradient)' }}
			/>
			{/* Subtle dot grid overlay. */}
			<div
				aria-hidden="true"
				className="pointer-events-none absolute inset-0 opacity-[0.35]"
				style={{
					backgroundImage:
						'radial-gradient(oklch(from var(--foreground) l c h / 6%) 1px, transparent 1px)',
					backgroundSize: '20px 20px',
				}}
			/>
			<div className="relative flex w-full max-w-sm flex-col">
				<BackendUnreachableBanner />
				<Card className="w-full" variant="elevated">
					<CardHeader className="items-center text-center">
						{/* Auth pages have no PageHeader, so this card title is the page's h1. */}
						<CardTitle as="h1" className="text-display text-3xl">
							{title}
						</CardTitle>
						{description && <CardDescription>{description}</CardDescription>}
					</CardHeader>
					{children}
				</Card>
			</div>
		</div>
	);
}

export { AuthPageLayout };
