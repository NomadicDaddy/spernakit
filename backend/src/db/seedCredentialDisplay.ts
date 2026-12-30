import { formatCredentialsForDisplay } from '../utils/auth/passwordGenerator.ts';

/**
 * Show the known passwords of a development seed on an interactive console. Credential plaintext
 * never goes through a logger (demo-account-seeding criterion 18), so this writes to stdout itself,
 * and without a console it writes nothing. A production seed uses firstSignInsFile.ts instead.
 */
export function printSeedCredentialsToConsole(
	credentials: { password: string; username: string }[],
): void {
	if (process.stdout.isTTY === true) {
		process.stdout.write(formatCredentialsForDisplay(credentials));
	}
}
