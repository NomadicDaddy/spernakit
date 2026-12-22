import { Value } from '@sinclair/typebox/value';

import { Type } from '../../config/configSchemaHelpers.ts';
import { AUTH_ACCOUNT_RATE_LIMIT_MAX_REQUESTS } from '../../constants/rateLimit.ts';
import { logger } from '../../utils/logger.ts';

const AuthSecuritySettingsSchema = Type.Object({
	authRateLimitEnabled: Type.Optional(Type.Boolean()),
	authRateLimitMaxRequests: Type.Optional(Type.Integer({ exclusiveMinimum: 0 })),
	authRateLimitWindowMinutes: Type.Optional(Type.Integer({ exclusiveMinimum: 0 })),
	enableAccountLocking: Type.Optional(Type.Boolean()),
	lockoutDurationMinutes: Type.Optional(Type.Number()),
	maxLoginAttempts: Type.Optional(Type.Number()),
	minPasswordAgeDays: Type.Optional(Type.Number()),
	passwordExpiryDays: Type.Optional(Type.Number()),
	passwordHistoryDepth: Type.Optional(Type.Number()),
	requirePasswordChange: Type.Optional(Type.Boolean()),
	requireSpecialCharacter: Type.Optional(Type.Boolean()),
	selfRegistrationEnabled: Type.Optional(Type.Boolean()),
});

/**
 * Auth security settings interface
 */
interface AuthSecuritySettings {
	authRateLimitEnabled: boolean;
	authRateLimitMaxRequests: number;
	authRateLimitWindowMinutes: number;
	enableAccountLocking: boolean;
	lockoutDurationMinutes: number;
	maxLoginAttempts: number;
	minPasswordAgeDays: number;
	passwordExpiryDays: number;
	passwordHistoryDepth: number;
	requirePasswordChange: boolean;
	requireSpecialCharacter: boolean;
	selfRegistrationEnabled: boolean;
}

/**
 * Default auth security settings
 */
const DEFAULT_AUTH_SECURITY_SETTINGS: AuthSecuritySettings = {
	authRateLimitEnabled: true,
	authRateLimitMaxRequests: 10,
	authRateLimitWindowMinutes: 15,
	enableAccountLocking: true,
	lockoutDurationMinutes: 15,
	// Derived as AUTH_ACCOUNT_RATE_LIMIT_MAX_REQUESTS + 1 so the lockout threshold sits
	// strictly ABOVE the per-account login rate limit. Within one rate-limit window a
	// known-username attacker is refused (HTTP 429) before reaching the threshold. The failure
	// counter has no window of its own, though: it is cleared only by a successful login or
	// by the next failure after a lock expires, so failures spread across windows can still
	// trip the lock.
	maxLoginAttempts: AUTH_ACCOUNT_RATE_LIMIT_MAX_REQUESTS + 1,
	minPasswordAgeDays: 1,
	passwordExpiryDays: 0,
	passwordHistoryDepth: 5,
	requirePasswordChange: false,
	requireSpecialCharacter: true,
	selfRegistrationEnabled: true,
};

/**
 * What each setting reads as when its stored value is unknown: a row that is empty, doesn't
 * parse, isn't an object, or holds a value the schema rejects. Unknown must never open access, so
 * self-registration is closed, and the protections that default on stay on. A number can't be
 * recovered from a row that doesn't parse, so numbers take the template defaults; a row that
 * parses keeps every valid number. requirePasswordChange only marks seeded users, so it keeps its
 * default rather than forcing a change on the seed account.
 */
const UNREADABLE_AUTH_SECURITY_SETTINGS: AuthSecuritySettings = {
	...DEFAULT_AUTH_SECURITY_SETTINGS,
	selfRegistrationEnabled: false,
};

const SETTINGS_KEY = 'authentication';

/** The effective settings, and the fields on fallback values because the row was unreadable. */
interface AuthSettingsRead {
	settings: AuthSecuritySettings;
	unreadableFields: string[];
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function logUnreadable(reason: string, fields: string[]): void {
	logger.error(
		{ fields, reason, settingsKey: SETTINGS_KEY },
		'Authentication settings are unreadable; the affected settings use their fallback values, ' +
			'and self-registration stays off until an administrator turns it on again',
	);
}

function unreadableRow(reason: string): AuthSettingsRead {
	const unreadableFields = Object.keys(UNREADABLE_AUTH_SECURITY_SETTINGS);
	logUnreadable(reason, unreadableFields);
	return { settings: { ...UNREADABLE_AUTH_SECURITY_SETTINGS }, unreadableFields };
}

/**
 * Parse a stored row.
 *
 * @param value - The row's raw JSON
 * @returns The parsed object, or the reason it can't be read
 */
function parseRow(value: string): Record<string, unknown> | string {
	if (value.trim() === '') return 'empty value';
	try {
		const parsed: unknown = JSON.parse(value);
		return isPlainObject(parsed) ? parsed : 'not an object';
	} catch {
		return 'invalid JSON';
	}
}

/**
 * Lay the row over the defaults: valid fields as stored, rejected ones as unreadable.
 *
 * @param row - The parsed row
 * @returns The merged settings and the fields the schema rejected
 */
function mergeFields(row: Record<string, unknown>): {
	rejected: string[];
	settings: AuthSecuritySettings;
} {
	const settings: AuthSecuritySettings = { ...DEFAULT_AUTH_SECURITY_SETTINGS };
	const unreadable: Record<string, unknown> = { ...UNREADABLE_AUTH_SECURITY_SETTINGS };
	const rejected: string[] = [];
	for (const [key, schema] of Object.entries(AuthSecuritySettingsSchema.properties)) {
		if (!(key in row)) continue;
		const valid = Value.Check(schema, row[key]);
		Object.assign(settings, { [key]: valid ? row[key] : unreadable[key] });
		if (!valid) rejected.push(key);
	}
	return { rejected, settings };
}

/**
 * Read the stored authentication settings row. No row gives the defaults; getAuthSettings seeds
 * the row first, so this happens only if seeding failed. A row that is empty, doesn't parse, or
 * isn't an object gives the unreadable set. In an object, each valid field is kept, each rejected
 * field takes its unreadable value, a missing field takes its default, and unknown keys are
 * dropped; if any field is rejected, self-registration is closed whatever the row says, because a
 * row that fails validation can't be trusted to have kept it. Every unreadable outcome is logged
 * at error.
 *
 * @param value - The row's raw JSON, or null when there is no row
 * @returns The effective settings and the fields on fallback values
 */
function readAuthSettingsRow(value: null | string): AuthSettingsRead {
	if (value === null) {
		return { settings: { ...DEFAULT_AUTH_SECURITY_SETTINGS }, unreadableFields: [] };
	}
	const row = parseRow(value);
	if (typeof row === 'string') {
		return unreadableRow(row);
	}

	const { rejected, settings } = mergeFields(row);
	if (rejected.length === 0) {
		return { settings, unreadableFields: [] };
	}

	settings.selfRegistrationEnabled = false;
	const unreadableFields = rejected.includes('selfRegistrationEnabled')
		? rejected
		: [...rejected, 'selfRegistrationEnabled'];
	logUnreadable(`rejected by the schema: ${rejected.join(', ')}`, unreadableFields);
	return { settings, unreadableFields };
}

/**
 * Log a save that replaces an unreadable row. The save writes the whole object, so the fallback
 * values of the fields it doesn't set become the stored values, and the error line stops: an
 * administrator who changed one unrelated setting has also confirmed these.
 *
 * @param fields - The unreadable fields the save stores with their fallback values
 */
function logSaveOverUnreadable(fields: string[]): void {
	logger.warn(
		{ fields, settingsKey: SETTINGS_KEY },
		'Authentication settings saved over an unreadable row; these fields are now stored with ' +
			'their fallback values (self-registration off unless the save turned it on)',
	);
}

export { DEFAULT_AUTH_SECURITY_SETTINGS, logSaveOverUnreadable, readAuthSettingsRow };
export type { AuthSecuritySettings, AuthSettingsRead };
