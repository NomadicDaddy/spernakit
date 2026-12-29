/**
 * Whose access token still counts after a restore, for test-backup-staging.
 * 36. Nobody's from before it:
 *     - not that of an account that was switched off after the backup, although the restored list of
 *       ended tokens doesn't know that
 *     - not that of an account made after the backup, neither before nor after a new account got
 *       its number
 *     A token issued after the restore counts, also for that new account.
 */
import type { RecoveryContext } from './backup-staging-recovery-cases.ts';

import { getConfig } from '../../backend/src/config/configLoader.ts';
import { getDb } from '../../backend/src/db/index.ts';
import { users } from '../../backend/src/db/schema/users.ts';
import { resolveUserFromRequest } from '../../backend/src/plugins/authRequest.ts';
import { signAccessToken } from '../../backend/src/plugins/authTokens.ts';
import { restoreFromBackup } from '../../backend/src/services/backup/backupCore.ts';
import { revokeAllUserTokens } from '../../backend/src/utils/auth/tokenBlacklist.ts';
import { generateEcKeyPair } from './crypto-keys.ts';

function idOf(username: string): number {
	const all = getDb().select().from(users).all();
	const row = all.find((user) => user.username === username);
	if (!row) throw new Error(`no account ${username}`);
	return row.id;
}

function tokenFor(id: number): string {
	return signAccessToken({ id, role: 'SYSOP' });
}

/** The account that the request guard sees behind a token, or null. */
function seenBehind(token: string): null | number {
	const cookie = `${getConfig().security.authCookieName}=${token}`;
	const request = new Request('http://localhost/api/v1/users', { headers: { cookie } });
	return resolveUserFromRequest(request)?.id ?? null;
}

/** 36. Every sign-in from before a restore has ended. */
export async function signOutCases(ctx: RecoveryContext, archive: string): Promise<void> {
	const pair = generateEcKeyPair();
	getConfig().security.jwtPrivateKey = pair.privateKey;
	getConfig().security.jwtPublicKey = pair.publicKey;
	// A token's time has whole seconds only, and the case before has just restored.
	await Bun.sleep(1100);
	const kept = idOf('kept');
	const switchedOff = tokenFor(kept);
	ctx.addUser('intruder');
	const intruderId = idOf('intruder');
	const intruder = tokenFor(intruderId);
	ctx.assert(seenBehind(switchedOff) === kept, '36: control: the first token counts');
	ctx.assert(seenBehind(intruder) === intruderId, '36: control: the second token counts');
	revokeAllUserTokens(kept, new Date(Date.now() + 60_000));
	ctx.assert(seenBehind(switchedOff) === null, '36: control: the first account is out');

	const restored = await restoreFromBackup(archive);
	ctx.assert(restored.success, `36: the restore succeeds, got ${String(restored.error)}`);
	ctx.assert(seenBehind(switchedOff) === null, '36: the account that was switched off stays out');
	ctx.assert(seenBehind(intruder) === null, '36: the account made after the backup is out');
	ctx.addUser('newcomer');
	const newcomer = idOf('newcomer');
	ctx.assert(newcomer === intruderId, '36: control: the new account has the old number');
	ctx.assert(seenBehind(intruder) === null, "36: the old token isn't the new account's");

	await Bun.sleep(1100);
	ctx.assert(seenBehind(tokenFor(newcomer)) === newcomer, '36: a new token counts');
	ctx.assert(seenBehind(tokenFor(kept)) === kept, '36: and so does one of an old account');
}
