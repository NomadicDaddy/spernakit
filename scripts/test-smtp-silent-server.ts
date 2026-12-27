#!/usr/bin/env bun
/**
 * Gate: a mail server that accepts the connection and then says nothing can't hold a send for long
 * (audit-outbound-ssrf-1790885878-smtp-host-and-port-are-runtime-settable-with-no-destination-guard-and-no-explici).
 *
 * The transport set no time limits, so nodemailer's own applied: 30 seconds for the greeting and
 * ten minutes for a silent socket. Sends through the real transport to a local server that never
 * greets, on a throwaway database, and asserts that it returns send_failed within 15 seconds.
 *
 * Run: bun scripts/test-smtp-silent-server.ts
 */
import { randomBytes } from 'node:crypto';
import { resolve } from 'node:path';
import { exit } from 'node:process';

import { getConfig, initializeConfig } from '../backend/src/config/configLoader.ts';
import { getDb } from '../backend/src/db/index.ts';
import { users } from '../backend/src/db/schema/users.ts';
import { sendEmail } from '../backend/src/services/email/smtpTransport.ts';
import { updateSmtpConfig } from '../backend/src/services/smtpService.ts';
import { startTempDatabase } from './lib/temp-db-app.ts';

const LIMIT_MS = 15_000;
const failures: string[] = [];
function assert(condition: boolean, message: string): void {
	if (!condition) failures.push(message);
}

let connections = 0;
const server = Bun.listen({
	hostname: '127.0.0.1',
	port: 0,
	socket: {
		data: () => {},
		open: () => {
			connections += 1;
		},
	},
});
initializeConfig();
const world = startTempDatabase(resolve(import.meta.dir, '..'), 'spernakit-smtp-silent-');
try {
	getConfig().security.encryptionKey = randomBytes(32).toString('hex');
	getDb()
		.insert(users)
		.values({
			email: 'sysop@example.com',
			id: 1,
			passwordHash: 'not-used',
			role: 'SYSOP',
			username: 'sysop',
		})
		.run();
	await updateSmtpConfig(
		{
			fromAddress: 'noreply@example.com',
			host: '127.0.0.1',
			password: randomBytes(12).toString('hex'),
			port: server.port,
			user: 'mailer@example.com',
		},
		1,
	);

	const started = performance.now();
	const sending = sendEmail({ subject: 'Silent', text: 'Silent', to: 'someone@example.com' });
	const result = await Promise.race([sending, Bun.sleep(LIMIT_MS)]);
	const seconds = ((performance.now() - started) / 1000).toFixed(1);
	assert(connections > 0, 'control: the send must reach the local server');
	assert(
		result?.reason === 'send_failed',
		`the send must fail within ${LIMIT_MS / 1000} seconds, got ${result?.reason ?? 'no answer'} after ${seconds}`,
	);
} finally {
	server.stop(true);
	await world.dispose();
}

if (failures.length > 0) {
	console.error('[FAIL] SMTP silent server:');
	for (const failure of failures) console.error(`  - ${failure}`);
	exit(1);
}
console.log('[OK] a mail server that never greets fails the send within the limit.');
