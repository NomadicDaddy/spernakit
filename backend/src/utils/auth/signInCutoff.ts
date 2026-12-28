import { and, eq, sql } from 'drizzle-orm';

import { getDb } from '../../db/index.ts';
import { settings } from '../../db/schema/settings.ts';

/** Holds the moment, in Unix seconds, up to which every access token has ended. */
const SIGN_INS_ENDED_KEY = 'auth.signInsEndedAt';

type SettingsWriter = Pick<ReturnType<typeof getDb>, 'insert'>;

/**
 * End every access token issued until now, whoever it names. A row for each account can't do that:
 * a token may name an account that this database doesn't hold, and whose number the next new account
 * will get.
 *
 * @param db - The database whose sign-ins end; it need not be the one in use
 */
function endAccessTokensUntilNow(db: SettingsWriter): void {
	const now = new Date();
	const value = String(Math.floor(now.getTime() / 1000));
	db.insert(settings)
		.values({
			description: 'Access tokens issued up to this moment have ended, because of a restore',
			key: SIGN_INS_ENDED_KEY,
			value,
		})
		.onConflictDoUpdate({
			set: { isDeleted: false, updatedAt: now, value },
			target: settings.key,
		})
		.run();
}

/**
 * Whether a token was issued before every sign-in was ended. A token's time has no fraction of a
 * second, so one from the very same second counts as before.
 *
 * @param tokenIssuedAt - When the token was issued
 * @returns True when the token has ended
 */
function isBeforeSignInCutoff(tokenIssuedAt: Date): boolean {
	const issuedAt = Math.floor(tokenIssuedAt.getTime() / 1000);
	const ended = getDb()
		.select({ id: settings.id })
		.from(settings)
		.where(
			and(
				eq(settings.key, SIGN_INS_ENDED_KEY),
				eq(settings.isDeleted, false),
				sql`CAST(${settings.value} AS INTEGER) >= ${issuedAt}`,
			),
		)
		.get();
	return ended !== undefined;
}

export { endAccessTokensUntilNow, isBeforeSignInCutoff };
