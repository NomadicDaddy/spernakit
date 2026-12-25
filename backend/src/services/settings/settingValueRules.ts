import { APP_FEATURES_KEYS, LAYOUT_MODES } from '../../constants/appFeatures.ts';

const LAYOUT_VALUES: readonly unknown[] = Object.values(LAYOUT_MODES);

/**
 * Check a value for the generic settings endpoint against what its reader can use. Every key that
 * endpoint may write holds a JSON boolean, except the default layout. A value the reader can't use
 * would be stored, answered with 200, and then read as off or as the fallback.
 *
 * @param key - A key from WRITABLE_SETTING_KEYS
 * @param value - The value as sent, a JSON-encoded string
 * @returns What is wrong with the value, or null when it can be stored
 */
function settingValueError(key: string, value: string): null | string {
	const isLayout = key === APP_FEATURES_KEYS.defaultLayoutMode;
	const expected = isLayout ? '"sidebar" or "topbar"' : 'true or false';
	const message = `The value of "${key}" must be ${expected}, written as JSON`;
	let parsed: unknown;
	try {
		parsed = JSON.parse(value);
	} catch {
		return message;
	}
	const isUsable = isLayout ? LAYOUT_VALUES.includes(parsed) : typeof parsed === 'boolean';
	return isUsable ? null : message;
}

export { settingValueError };
