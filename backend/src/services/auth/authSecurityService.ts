import { getConfig } from '../../config/configLoader.ts';
import { MS_PER_DAY } from '../../constants/scheduler.ts';
import { getByKeyRaw, seedDefault, update } from '../settingsService.ts';
import {
	type AuthSecuritySettings,
	type AuthSettingsRead,
	DEFAULT_AUTH_SECURITY_SETTINGS,
	logSaveOverUnreadable,
	readAuthSettingsRow,
} from './authSettingsRead.ts';

/** Simple TTL cache for auth security settings. TTL: 60 seconds. */
let cachedRead: AuthSettingsRead | null = null;
let settingsCacheExpiresAt = 0;

/**
 * Ensure auth security settings exist in database (seed if not).
 * This ensures the database is the single source of truth.
 */
function ensureAuthSettingsSeeded(): void {
	seedDefault(
		'authentication',
		DEFAULT_AUTH_SECURITY_SETTINGS,
		'Authentication security settings',
	);
}

/**
 * Read the auth settings row through the 60-second cache, seeding it first if absent.
 *
 * @returns The effective settings and the fields on fallback values
 */
function loadAuthSettings(): AuthSettingsRead {
	if (cachedRead && Date.now() < settingsCacheExpiresAt) {
		return cachedRead;
	}

	ensureAuthSettingsSeeded();

	const setting = getByKeyRaw('authentication');
	// The value column is nullable: a row holding NULL is a damaged row, not a missing one.
	cachedRead = readAuthSettingsRow(setting ? (setting.value ?? '') : null);
	settingsCacheExpiresAt = Date.now() + 60_000;
	return cachedRead;
}

/**
 * Get auth security settings from database.
 * Seeds default settings if not present. An unreadable row is read closed (self-registration
 * off) and logged at error once per cache load; see readAuthSettingsRow.
 *
 * @returns Auth security settings
 */
function getAuthSettings(): AuthSecuritySettings {
	return loadAuthSettings().settings;
}

/**
 * Update auth security settings in database.
 *
 * @param settings - New auth security settings
 * @param updatedBy - User ID making the change
 * @returns Updated setting row
 */
function updateAuthSettings(
	settings: Partial<AuthSecuritySettings>,
	updatedBy: number,
): AuthSecuritySettings {
	const current = loadAuthSettings();
	const merged = { ...current.settings, ...settings };
	const filled = current.unreadableFields.filter((field) => !(field in settings));

	update({
		description: 'Authentication security settings',
		key: 'authentication',
		updatedBy,
		value: JSON.stringify(merged),
	});
	if (filled.length > 0) {
		logSaveOverUnreadable(filled);
	}

	clearAuthSettingsCache();
	return merged;
}

/** Forget the cached settings, so the next read takes them from the database. */
function clearAuthSettingsCache(): void {
	cachedRead = null;
	settingsCacheExpiresAt = 0;
}

/**
 * Check if a password has expired based on password expiry settings.
 *
 * @param passwordChangedAt - Timestamp when password was last changed
 * @returns True if password has expired
 */
function isPasswordExpired(passwordChangedAt: Date | null): boolean {
	const authSettings = getAuthSettings();

	if (authSettings.passwordExpiryDays <= 0) {
		return false;
	}

	if (!passwordChangedAt) {
		// No explicit password change recorded — treat as expired when expiry is enabled
		// to force a password change on next login for accounts with stale credentials
		return true;
	}

	const expiryMs = authSettings.passwordExpiryDays * MS_PER_DAY;
	const age = Date.now() - passwordChangedAt.getTime();

	return age > expiryMs;
}

/**
 * Check if password meets minimum age requirement.
 *
 * @param passwordChangedAt - Timestamp when password was last changed
 * @returns True if password meets minimum age requirement
 */
function meetsMinPasswordAge(passwordChangedAt: Date | null): boolean {
	const authSettings = getAuthSettings();

	if (authSettings.minPasswordAgeDays <= 0) {
		return true;
	}

	if (!passwordChangedAt) {
		return true;
	}

	const minAgeMs = authSettings.minPasswordAgeDays * MS_PER_DAY;
	const age = Date.now() - passwordChangedAt.getTime();

	return age >= minAgeMs;
}

/**
 * Whether auth rate limiting is actually throttling requests, rather than merely switched on.
 *
 * Two switches have to agree. `authRateLimitEnabled` is the record a SYSOP edits in Settings, and
 * `rateLimit.authEnabled` is the pre-boot kill-switch a deployment sets in its config file to turn
 * auth limits off without touching the database. `authRateLimitPlugin` returns early unless both
 * are on, so reading only the first told an administrator that brute-force protection was active
 * while every auth request went through unthrottled, and the Runtime Config page next door
 * reported the opposite of the Authentication page.
 *
 * This is the one place that answers the question, so the plugin that enforces the limit and the
 * settings API that describes it cannot drift apart again.
 *
 * @param settings - The stored auth security settings, already read by the caller.
 * @returns True when a request to an auth route would be counted against a limit.
 */
function isAuthRateLimitInEffect(settings: AuthSecuritySettings): boolean {
	return settings.authRateLimitEnabled && getConfig().rateLimit.authEnabled;
}

export {
	clearAuthSettingsCache,
	getAuthSettings,
	isAuthRateLimitInEffect,
	isPasswordExpired,
	meetsMinPasswordAge,
	updateAuthSettings,
};
export type { AuthSecuritySettings };
