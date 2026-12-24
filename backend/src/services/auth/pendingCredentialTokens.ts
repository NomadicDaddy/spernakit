import { and, eq, isNull } from 'drizzle-orm';

import type { getDb } from '../../db/index.ts';

import { emailChangeTokens } from '../../db/schema/emailChangeTokens.ts';

type DbTransaction = Parameters<Parameters<ReturnType<typeof getDb>['transaction']>[0]>[0];

/**
 * Cancel every email change a user has pending, inside the caller's transaction.
 *
 * An email-change link proves only that someone knew the password when it was requested. Once the
 * password or the email changes, that proof is out of date: a link left live lets whoever asked
 * for it move the account to their own address after the owner has locked them out.
 *
 * @param userId - The account whose pending links stop working.
 * @param tx - The transaction that writes the new password or email.
 */
function cancelPendingEmailChanges(userId: number, tx: DbTransaction): void {
	tx.update(emailChangeTokens)
		.set({ consumedAt: new Date() })
		.where(and(eq(emailChangeTokens.userId, userId), isNull(emailChangeTokens.consumedAt)))
		.run();
}

export { cancelPendingEmailChanges };
