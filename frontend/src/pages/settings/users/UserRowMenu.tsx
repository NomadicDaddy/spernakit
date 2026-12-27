import { Eye, KeyRound, LockOpen, MailCheck, MoreHorizontal, Trash2, UserPen } from 'lucide-react';

import type { User } from '@/api/types';

import { Button } from '@/components/ui/button';
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useAuthorization } from '@/hooks/useAuthorization';
import { hasMinimumRole } from '@/types/roles';

function isUserLocked(user: User): boolean {
	const hasActiveLock = user.lockedUntil && new Date(user.lockedUntil) > new Date();
	const hasFailedAttempts = user.failedLoginAttempts && user.failedLoginAttempts > 0;
	return !!(hasActiveLock || hasFailedAttempts);
}

interface UserRowActions {
	onDelete: (user: User) => void;
	onEdit: (user: User) => void;
	onImpersonate: (user: User) => void;
	onResendVerification: (user: User) => void;
	onResetPassword: (user: User) => void;
	onUnlock: (user: User) => void;
}

interface UserRowMenuProps {
	actions: UserRowActions;
	user: User;
}

/** The entries about signing in: the password, the email address and a lock. */
function AccountActions({ actions, user }: UserRowMenuProps) {
	const { isAdmin, user: currentUser } = useAuthorization();
	// The server takes this one only for an unverified address of a user with a lower role.
	const canResendVerification =
		!user.emailVerified &&
		isAdmin() &&
		currentUser !== null &&
		!hasMinimumRole(user.role, currentUser.role);

	return (
		<>
			{isAdmin() && currentUser?.id !== user.id && (
				<DropdownMenuItem onClick={() => actions.onResetPassword(user)}>
					<KeyRound aria-hidden="true" className="size-4" />
					Reset Password
				</DropdownMenuItem>
			)}
			{canResendVerification && (
				<DropdownMenuItem onClick={() => actions.onResendVerification(user)}>
					<MailCheck aria-hidden="true" className="size-4" />
					Resend verification email
				</DropdownMenuItem>
			)}
			{isUserLocked(user) && (
				<DropdownMenuItem onClick={() => actions.onUnlock(user)}>
					<LockOpen aria-hidden="true" className="size-4" />
					Unlock Account
				</DropdownMenuItem>
			)}
		</>
	);
}

/** What the signed-in administrator can do with one user of the list. */
function UserRowMenu({ actions, user }: UserRowMenuProps) {
	const { isSysop, user: currentUser } = useAuthorization();

	return (
		<DropdownMenu>
			<DropdownMenuTrigger asChild>
				<Button aria-label="User actions" size="icon" variant="ghost">
					<MoreHorizontal aria-hidden="true" className="size-4" />
				</Button>
			</DropdownMenuTrigger>
			<DropdownMenuContent align="end">
				<DropdownMenuItem onClick={() => actions.onEdit(user)}>
					<UserPen aria-hidden="true" className="size-4" />
					Edit
				</DropdownMenuItem>
				{isSysop() && currentUser?.id !== user.id && (
					<DropdownMenuItem onClick={() => actions.onImpersonate(user)}>
						<Eye aria-hidden="true" className="size-4" />
						Impersonate
					</DropdownMenuItem>
				)}
				<AccountActions actions={actions} user={user} />
				<DropdownMenuItem onClick={() => actions.onDelete(user)} variant="destructive">
					<Trash2 aria-hidden="true" className="size-4" />
					Delete
				</DropdownMenuItem>
			</DropdownMenuContent>
		</DropdownMenu>
	);
}

export { type UserRowActions, UserRowMenu };
