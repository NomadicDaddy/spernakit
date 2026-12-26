/**
 * Substrings in column names that indicate sensitive data requiring redaction.
 *
 * Redaction is keyed on the result's column names (plus the value shapes below), so a column
 * aliased in a read-only query is not covered by these name rules. That is accepted: the console
 * is SYSOP-only, and the SYSOP already controls the database and its backups.
 */
const SENSITIVE_COLUMN_PATTERNS = [
	'_encrypted',
	'access_token',
	'api_key',
	'backup_codes',
	'bearer',
	'credential',
	'csrf_token',
	'encryption_key',
	'jwt_key',
	'key_hash',
	'nonce',
	'password_hash',
	'private_key',
	'refresh_token',
	'refresh_token_hash',
	'reset_token',
	'secret',
	'share_token',
	'token_hash',
	'verification_token',
	'verifier',
] as const;

/** Patterns that match sensitive values regardless of column name. */
const SENSITIVE_VALUE_PATTERNS: RegExp[] = [
	/^\$2[aby]\$\d{2}\$/, // bcrypt hash
	/^\$argon2/, // argon2 hash
	/^-----BEGIN .+ KEY-----/, // PEM-encoded key
	/^eyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\./, // JWT token
	/^[0-9a-f]{64}$/, // 64-hex token or token hash (32 random bytes, or a sha256 digest)
];

const REDACTED = '[REDACTED]';

/**
 * What SQLite adds to the name of a second column of the same name in one result: `value:1`.
 * The rules below go by the name without it.
 */
const REPEATED_COLUMN_SUFFIX = /:\d+$/;

/**
 * Exact base-schema column names that contain a pattern above but hold no secret: the settings
 * flag that redactRow itself reads, and a reset token's expiry time. Only these names are exempt
 * from the name rules (redaction and write blocking); any other name containing a pattern, a
 * derived app's included, is still treated as a credential. Their values still pass the
 * value-shape rules.
 */
const NON_SECRET_COLUMNS: ReadonlySet<string> = new Set(['is_encrypted', 'reset_token_expires_at']);

function baseColumnName(columnName: string): string {
	return columnName.replace(REPEATED_COLUMN_SUFFIX, '').toLowerCase();
}

/**
 * Check whether a column name matches a sensitive pattern.
 * @param columnName
 * @returns True if the column name matches a sensitive pattern.
 */
function isSensitiveColumn(columnName: string): boolean {
	const name = baseColumnName(columnName);
	if (NON_SECRET_COLUMNS.has(name)) return false;
	return SENSITIVE_COLUMN_PATTERNS.some((pattern) => name.includes(pattern));
}

/**
 * Check whether a value matches a known sensitive data pattern.
 * @param value - The value to check.
 * @returns True if the value matches a sensitive pattern.
 */
function isSensitiveValue(value: unknown): boolean {
	if (typeof value !== 'string') return false;
	return SENSITIVE_VALUE_PATTERNS.some((pattern) => pattern.test(value));
}

/**
 * Redact sensitive column values from a single data row.
 * Also masks encrypted settings values (is_encrypted = true → value = '[REDACTED]'). A result that
 * joins two settings rows has two of each, and one set flag masks both values.
 * @param row
 * @returns Row with sensitive values replaced by '[REDACTED]'.
 */
function redactRow(row: Record<string, unknown>): Record<string, unknown> {
	const result: Record<string, unknown> = {};
	const isEncryptedRow = Object.entries(row).some(
		([key, value]) => baseColumnName(key) === 'is_encrypted' && (value === 1 || value === true),
	);

	for (const [key, value] of Object.entries(row)) {
		if (isSensitiveColumn(key) && value !== null) {
			result[key] = REDACTED;
		} else if (baseColumnName(key) === 'value' && isEncryptedRow && value !== null) {
			result[key] = REDACTED;
		} else if (isSensitiveValue(value)) {
			result[key] = REDACTED;
		} else {
			result[key] = value;
		}
	}
	return result;
}

/**
 * Redact sensitive columns from an array of data rows.
 * @param rows
 * @returns Rows with sensitive values replaced by '[REDACTED]'.
 */
function redactSensitiveColumns(rows: Record<string, unknown>[]): Record<string, unknown>[] {
	return rows.map(redactRow);
}

/**
 * Check if any keys in the provided data object target sensitive columns.
 * Prevents writes to authentication/credential columns via the database admin UI.
 *
 * @param keys - Column names being written
 * @returns Array of blocked column names, or empty array if all columns are safe
 */
function getSensitiveWriteColumns(keys: string[]): string[] {
	return keys.filter((key) => isSensitiveColumn(key));
}

export { getSensitiveWriteColumns, redactRow, redactSensitiveColumns };
