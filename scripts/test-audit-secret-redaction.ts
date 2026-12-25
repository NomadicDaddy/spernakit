#!/usr/bin/env bun
/**
 * Regression coverage for credentials kept in the audit trail
 * (audit-secret-handling-retention-1792504357-audit-trail-persistence-retains-credential-shaped-
 * values-under-permitted-identif).
 *
 * The audit plugin copies a few identifier fields of each mutating request (title, name, location)
 * into the row it stores, and explicit callers store their own details. Both kept a pasted key, a
 * token or a credential-bearing URL verbatim, because the field itself was a permitted one.
 *
 * This gate writes rows through the real auditService.log into a migrated temp database and reads
 * them back. Every sentinel is assembled at run time, so no credential-shaped literal sits in the
 * source. It asserts:
 *  1. No sentinel survives anywhere in a stored row's details: a provider key in a title, nested
 *     credential fields and one inside an array, a JSON-encoded string, a Bearer header, and the
 *     userinfo, query and fragment of a URL.
 *  2. Identifiers survive: the entity fields, an ordinary title, numbers and booleans (including
 *     counts and flags whose names only mention a credential), a request path, and a URL's
 *     scheme, host and path. A number in a field named for a credential (password, accessToken)
 *     is removed (Morticia #68306).
 *  3. Attribution survives: userId and impersonatedBy are stored as given.
 *  4. The caller's details object is not modified.
 *  5. A URL registered as a configured secret (alerting.webhook.url, which carries its credential in
 *     its path) is censored whole, even though it also has a query, while an unregistered URL keeps
 *     its path (Roger #68303).
 *  6. The SQL sandbox, which can read those rows, runs one SELECT statement and refuses the rest,
 *     and its connection can't write whatever the statement check lets through.
 */
import { randomBytes } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { initializeConfig } from '../backend/src/config/configLoader.ts';
import { getDb } from '../backend/src/db/index.ts';
import { auditLogs } from '../backend/src/db/schema/auditLogs.ts';
import { users } from '../backend/src/db/schema/users.ts';
import { log } from '../backend/src/services/auditService.ts';
import { executeReadOnlyQuery } from '../backend/src/services/database-admin/queryExecutor.ts';
import {
	closeReadOnlyClient,
	getReadOnlyClient,
} from '../backend/src/services/database-admin/rawClient.ts';
import { registerLogSecretValues } from '../backend/src/utils/logSecretRedaction.ts';
import { startTempDatabase } from './lib/temp-db-app.ts';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const failures: string[] = [];
let checks = 0;
function assert(condition: boolean, message: string): void {
	checks += 1;
	if (!condition) failures.push(message);
}

/** A random alphanumeric run, so every sentinel is unique to this run and found nowhere else. */
function token(length: number): string {
	const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
	return [...randomBytes(length)].map((byte) => alphabet[byte % alphabet.length]).join('');
}

const marker = token(10);
const providerKey = ['sk', 'proj', `${marker}${token(28)}`].join('-');
const nestedPassword = `pw${marker}${token(12)}`;
const arraySecret = `as${marker}${token(12)}`;
const jsonSecret = `js${marker}${token(12)}`;
const bearer = `br${marker}${token(24)}`;
const urlUser = `uu${marker}${token(6)}`;
const urlPass = `up${marker}${token(10)}`;
const queryToken = `qt${marker}${token(16)}`;
const fragmentToken = `ft${marker}${token(16)}`;
const pathCredential = `pc${marker}${token(24)}`;
const registeredWebhook = `https://hooks.example.com/services/T0/B0/${pathCredential}?v=1`;
const sentinels = [
	pathCredential,
	providerKey,
	nestedPassword,
	arraySecret,
	jsonSecret,
	bearer,
	urlUser,
	urlPass,
	queryToken,
	fragmentToken,
];

/** Writes both rows and reads them back, so the database is disposed whatever happens here. */
function writeAndRead(
	pluginShaped: Record<string, unknown>,
	explicit: Record<string, unknown>,
): (typeof auditLogs.$inferSelect)[] {
	getDb()
		.insert(users)
		.values([
			{
				email: 'sysop@example.com',
				id: 1,
				passwordHash: 'x',
				role: 'SYSOP',
				username: 'sysop',
			},
			{
				email: 'admin@example.com',
				id: 2,
				passwordHash: 'x',
				role: 'ADMIN',
				username: 'admin',
			},
		])
		.run();
	log({
		action: 'POST /api/v1/items',
		details: pluginShaped,
		entityId: '7',
		entityType: 'items',
		impersonatedBy: 1,
		userId: 2,
	});
	log({ action: 'scheduler.cleanup', details: explicit, entityType: 'system', userId: 1 });
	return getDb().select().from(auditLogs).all();
}

/** 6. The server's rule is the only one; the SQL tab checks nothing but an empty field. */
function checkSandboxIsReadOnly(): void {
	const count = 'SELECT COUNT(*) AS n FROM audit_logs';
	const read = executeReadOnlyQuery(`${count};`);
	assert(read.success && read.data.rows[0]?.n === 2, 'the sandbox runs a SELECT statement');

	const insert = "INSERT INTO audit_logs (action) VALUES ('sandbox')";
	const refusals: [string, string][] = [
		[`WITH c AS (${count}) SELECT n FROM c`, 'Only SELECT queries are allowed'],
		[`EXPLAIN ${count}`, 'Only SELECT queries are allowed'],
		[insert, 'Only SELECT queries are allowed'],
		[`${count}; ${insert}`, 'Only single SQL statements are allowed'],
	];
	for (const [sql, reason] of refusals) {
		const answer = executeReadOnlyQuery(sql);
		const error = answer.success ? 'it ran' : answer.error;
		assert(error.startsWith(reason), `the sandbox refuses "${sql}", got: ${error}`);
	}

	let written = 'it was written';
	try {
		getReadOnlyClient().prepare(insert).run();
	} catch (err) {
		written = String(err);
	}
	assert(written.includes('readonly'), `the sandbox connection can't write, got: ${written}`);
	const after = executeReadOnlyQuery(count);
	assert(after.success && after.data.rows[0]?.n === 2, 'no refused statement left a row');
}

async function run(): Promise<void> {
	initializeConfig();
	// Registered the way configLoader registers the merged config's alerting.webhook.url.
	registerLogSecretValues({ alerting: { webhook: { url: registeredWebhook } } });

	// Shaped like the audit plugin's own rows: request metadata plus the picked identifier fields.
	const pluginShaped = {
		body: {
			location: `https://${urlUser}:${urlPass}@hooks.example.com/services/team-alerts?token=${queryToken}#${fragmentToken}`,
			name: 'Quarterly report',
			title: `Rotate the key ${providerKey} before Friday`,
		},
		method: 'POST',
		path: '/api/v1/items/7',
		statusCode: 201,
	};
	// Shaped like an explicit caller's details.
	const explicit = {
		accessToken: 987_654_321,
		apiKeyEnabled: true,
		config: { nested: { deeper: { password: nestedPassword } } },
		description: JSON.stringify({ name: 'keep-this-name', password: jsonSecret }),
		durationMs: 42,
		enabled: true,
		items: [{ label: 'first' }, { secret: arraySecret }],
		message: `Authorization: Bearer ${bearer}`,
		password: 135_792_468,
		refreshTokensCleaned: 3,
		tokenCount: 5,
		webhookTarget: `Delivery to ${registeredWebhook} failed`,
	};
	const before = JSON.stringify([pluginShaped, explicit]);

	const db = startTempDatabase(repoRoot, 'spernakit-audit-secret-');
	let rows: (typeof auditLogs.$inferSelect)[];
	try {
		rows = writeAndRead(pluginShaped, explicit);
		checkSandboxIsReadOnly();
	} finally {
		closeReadOnlyClient();
		await db.dispose();
	}

	assert(rows.length === 2, `two audit rows are stored, found ${String(rows.length)}`);
	const stored = JSON.stringify(rows.map((row) => row.details));
	for (const sentinel of sentinels) {
		assert(
			!stored.includes(sentinel),
			`a sentinel survived in stored details: ${sentinel.slice(0, 4)}…`,
		);
	}
	assert(!stored.includes(marker), 'no part of any sentinel survives');

	const [first, second] = rows;
	const firstText = JSON.stringify(first?.details);
	const secondText = JSON.stringify(second?.details);
	assert(firstText.includes('Quarterly report'), 'an ordinary name survives');
	assert(firstText.includes('Rotate the key'), 'the rest of a title survives around the key');
	assert(firstText.includes('/api/v1/items/7'), 'the request path survives');
	assert(
		firstText.includes('https://hooks.example.com/services/team-alerts'),
		'a URL keeps its scheme, host and path',
	);
	assert(firstText.includes('"statusCode":201'), 'a status code survives as a number');
	assert(secondText.includes('"durationMs":42'), 'a duration survives as a number');
	assert(secondText.includes('"enabled":true'), 'a boolean survives');
	assert(
		secondText.includes('"refreshTokensCleaned":3'),
		'a count under a token-named key survives',
	);
	assert(secondText.includes('"tokenCount":5'), 'a count named after tokens survives');
	assert(secondText.includes('"apiKeyEnabled":true'), 'a flag named after an API key survives');
	assert(
		secondText.includes('"password":"[REDACTED]"') && !secondText.includes('135792468'),
		'a numeric password is a credential and is removed (Morticia #68306)',
	);
	assert(
		secondText.includes('"accessToken":"[REDACTED]"') && !secondText.includes('987654321'),
		'a number in a field named for a token is removed',
	);
	assert(secondText.includes('keep-this-name'), 'an identifier inside a JSON string survives');
	assert(secondText.includes('"label":"first"'), 'an ordinary array element survives');
	assert(
		secondText.includes('Delivery to [REDACTED] failed'),
		'a registered webhook URL is censored whole, around its surrounding text',
	);

	assert(first?.entityType === 'items' && first.entityId === '7', 'the entity fields survive');
	assert(first?.userId === 2 && first.impersonatedBy === 1, 'both attribution fields survive');
	assert(
		second?.userId === 1 && second.impersonatedBy === null,
		'an explicit row keeps its actor',
	);

	assert(
		JSON.stringify([pluginShaped, explicit]) === before,
		"the caller's details are not modified",
	);

	if (failures.length === 0) {
		console.log(`[OK] audit-secret-redaction: ${String(checks)} assertions.`);
		process.exit(0);
	}
	console.error('[FAIL] audit-secret-redaction:');
	for (const failure of failures) console.error(' -', failure);
	process.exit(1);
}

run().catch((err: unknown) => {
	console.error('Fatal error in test-audit-secret-redaction:', err);
	process.exit(1);
});
