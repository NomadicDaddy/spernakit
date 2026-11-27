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
 * Whether a column is a boolean flag (is_*) or a timestamp (*_at). These hold no secret even when
 * their name contains a pattern above (is_encrypted, reset_token_expires_at), so the name rules
 * neither redact them nor block writes to them. Their values still pass the value-shape rules.
 * @param lower - The column name, lower-cased.
 * @returns True for a flag or timestamp column.
 */
function isFlagOrTimestampColumn(lower: string): boolean {
	return lower.startsWith('is_') || lower.endsWith('_at');
}

/**
 * Check whether a column name matches a sensitive pattern.
 * @param columnName
 * @returns True if the column name matches a sensitive pattern.
 */
function isSensitiveColumn(columnName: string): boolean {
	const lower = columnName.toLowerCase();
	if (isFlagOrTimestampColumn(lower)) return false;
	return SENSITIVE_COLUMN_PATTERNS.some((pattern) => lower.includes(pattern));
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
 * Also masks encrypted settings values (is_encrypted = true → value = '[REDACTED]').
 * @param row
 * @returns Row with sensitive values replaced by '[REDACTED]'.
 */
function redactRow(row: Record<string, unknown>): Record<string, unknown> {
	const result: Record<string, unknown> = {};
	const isEncryptedRow = row.is_encrypted === 1 || row.is_encrypted === true;

	for (const [key, value] of Object.entries(row)) {
		if (isSensitiveColumn(key) && value !== null) {
			result[key] = REDACTED;
		} else if (key === 'value' && isEncryptedRow && value !== null) {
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
