#!/usr/bin/env bun
/**
 * Regression coverage for the database-admin redaction rules
 * (audit-secret-handling-retention-1790887884-database-admin-redaction-is-keyed-on-result-column-
 * names-aliased-columns-and-sev).
 *
 * The console redacted by column-name substrings that missed real credential columns
 * (dashboard_configs.share_token, pkce_verifiers.verifier, users.reset_token and the *_encrypted
 * columns), and by value shapes that knew only bcrypt, PEM and JWT. It asserts, on the pure
 * functions the services call (no database needed):
 *  1. Each credential column, named or newly covered, comes back '[REDACTED]', and a null stays null.
 *  2. A flag (is_encrypted) or timestamp (reset_token_expires_at) whose name contains a pattern keeps
 *     its value, and an encrypted settings row still has its value redacted.
 *  3. An argon2 hash and a 64-character lowercase hex value are redacted under an innocuous name, so
 *     a share token aliased in a read-only query is still caught by its value; near misses are not.
 *  4. getSensitiveWriteColumns blocks writes to the credential columns, but not to the flag and
 *     timestamp columns above.
 *  5. Only those two exact names are exempt: a derived schema's credential column shaped like a
 *     flag (is_*) or a timestamp (*_at) is still redacted, and writes to it are still refused.
 */
import {
	getSensitiveWriteColumns,
	redactRow,
	redactSensitiveColumns,
} from '../backend/src/services/database-admin/redaction.ts';

const REDACTED = '[REDACTED]';
const HEX64 = 'a'.repeat(32) + '0123456789abcdef'.repeat(2);
const failures: string[] = [];
let checks = 0;

function assert(condition: boolean, message: string): void {
	checks += 1;
	if (!condition) failures.push(message);
}

/** 1. Credential columns are redacted by name, and nulls are left alone. */
function checkCredentialColumns(): void {
	const columns = [
		'share_token',
		'reset_token',
		'email_verification_token',
		'verifier',
		'backup_codes_encrypted',
		'access_token_encrypted',
		'refresh_token_encrypted',
		'secret_encrypted',
		'password_hash',
		'token_hash',
	];
	for (const column of columns) {
		const row = redactRow({ [column]: 'plain-value', id: 7 });
		assert(
			row[column] === REDACTED,
			`${column} is redacted by name (got ${String(row[column])})`,
		);
		assert(row.id === 7, `${column}: the row's other columns are kept`);
	}
	const nullRow = redactRow({ share_token: null });
	assert(nullRow.share_token === null, 'a null credential column stays null');
}

/** 2. Flags and timestamps keep their values; encrypted settings values are still redacted. */
function checkFlagsAndTimestamps(): void {
	const user = redactRow({ reset_token: 'plain-value', reset_token_expires_at: 1795000000 });
	assert(user.reset_token === REDACTED, 'reset_token is redacted beside its timestamp');
	assert(user.reset_token_expires_at === 1795000000, 'reset_token_expires_at keeps its value');
	const setting = redactRow({ is_encrypted: 1, key: 'smtp_config', value: 'ciphertext' });
	assert(setting.is_encrypted === 1, 'is_encrypted keeps its value');
	assert(setting.value === REDACTED, "an encrypted setting's value is still redacted");
	assert(setting.key === 'smtp_config', "an encrypted setting's key is kept");
	const plain = redactRow({ is_encrypted: 0, key: 'site_name', value: 'Example' });
	assert(plain.value === 'Example', "an unencrypted setting's value is kept");
}

/** 3. Value shapes are redacted under any name; near misses are not. */
function checkValueShapes(): void {
	const [aliased] = redactSensitiveColumns([
		{
			a: '$argon2id$v=19$m=65536,t=2,p=1$c2FsdA$aGFzaA',
			b: HEX64,
			c: '$2b$10$abcdefghijklmnopqrstuv',
			d: HEX64.slice(1),
			e: HEX64.toUpperCase(),
			f: `${HEX64}0`,
			g: 'Quarterly report',
		},
	]);
	assert(aliased?.a === REDACTED, 'an argon2 hash is redacted by value');
	assert(aliased?.b === REDACTED, 'a 64-hex value (an aliased share token) is redacted by value');
	assert(aliased?.c === REDACTED, 'a bcrypt hash is still redacted by value');
	assert(aliased?.d === HEX64.slice(1), 'a 63-hex value is kept');
	assert(aliased?.e === HEX64.toUpperCase(), 'an uppercase 64-hex value is kept');
	assert(aliased?.f === `${HEX64}0`, 'a 65-hex value is kept');
	assert(aliased?.g === 'Quarterly report', 'ordinary text is kept');
}

/** 4. Writes to credential columns are blocked; flags and timestamps stay writable. */
function checkWriteBlocking(): void {
	const blocked = getSensitiveWriteColumns([
		'share_token',
		'reset_token',
		'email_verification_token',
		'verifier',
		'backup_codes_encrypted',
		'is_encrypted',
		'reset_token_expires_at',
		'display_name',
	]);
	const expected = [
		'share_token',
		'reset_token',
		'email_verification_token',
		'verifier',
		'backup_codes_encrypted',
	];
	assert(
		JSON.stringify(blocked) === JSON.stringify(expected),
		`writes are blocked exactly for the credential columns (got ${JSON.stringify(blocked)})`,
	);
}

/** 5. A derived schema's credential columns shaped like flags or timestamps are not exempt. */
function checkDerivedSchemaNames(): void {
	const derived = ['is_api_key_secret', 'oauth_refresh_token_at', 'share_token_encrypted_at'];
	const row = redactRow(Object.fromEntries(derived.map((column) => [column, 'plain-value'])));
	for (const column of derived) {
		assert(row[column] === REDACTED, `derived column ${column} is still redacted by name`);
	}
	const blocked = getSensitiveWriteColumns([
		...derived,
		'Is_Encrypted',
		'RESET_TOKEN_EXPIRES_AT',
	]);
	assert(
		JSON.stringify(blocked) === JSON.stringify(derived),
		`writes to the derived columns are refused and only the two exact exemptions pass, in any case (got ${JSON.stringify(blocked)})`,
	);
}

checkCredentialColumns();
checkFlagsAndTimestamps();
checkValueShapes();
checkWriteBlocking();
checkDerivedSchemaNames();

if (failures.length === 0) {
	console.log(`[OK] db-admin-redaction: ${String(checks)} assertions.`);
	process.exit(0);
}
console.error('[FAIL] db-admin-redaction:');
for (const failure of failures) console.error(' -', failure);
process.exit(1);
