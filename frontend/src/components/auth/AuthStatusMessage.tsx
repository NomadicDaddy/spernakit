import { Link } from 'react-router';

import { CardContent } from '@/components/ui/card';

import { AuthFooterLink } from './AuthFooterLink';
import { AuthPageLayout } from './AuthPageLayout';

interface AuthStatusMessageProps {
	description: string;
	linkText: string;
	linkTo: string;
	/** Another way on, shown below the main one. */
	secondaryLink?: { text: string; to: string };
	title: string;
}

function AuthStatusMessage({
	description,
	linkText,
	linkTo,
	secondaryLink,
	title,
}: AuthStatusMessageProps) {
	return (
		<AuthPageLayout description={description} title={title}>
			<CardContent className="text-center">
				<Link
					className="rounded-sm text-sm text-primary hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:outline-none"
					to={linkTo}>
					{linkText}
				</Link>
				{secondaryLink && (
					<AuthFooterLink linkText={secondaryLink.text} to={secondaryLink.to} />
				)}
			</CardContent>
		</AuthPageLayout>
	);
}

export { AuthStatusMessage };
