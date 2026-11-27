/**
 * Credential scrubbing for audit-trail details, applied to every row before it is stored.
 *
 * The audit plugin keeps a short list of identifier fields from each mutating request (a title, a
 * name, a location) and explicit callers pass their own details, so an operator who pastes a key,
 * a token or a credential-bearing URL into one of those fields would otherwise leave a permanent
 * copy in the audit log. Field-name filtering cannot catch that, because the field is a legitimate
 * one; the value is what has to be checked.
 *
 * @module auditRedaction
 */
import { REDACTED, redactText, SENSITIVE_KEY } from './logSecretRedaction.ts';

/**
 * Recognizable provider credential shapes. Each needs a distinctive prefix and enough length that
 * ordinary words and identifiers cannot match.
 */
const PROVIDER_KEY_PATTERNS: readonly RegExp[] = [
	/\bsk-[A-Za-z0-9_-]{20,}/g,
	/\b[rs]k_(?:live|test)_[A-Za-z0-9]{16,}/g,
	/\bgh[opsur]_[A-Za-z0-9]{30,}/g,
	/\bgithub_pat_[A-Za-z0-9_]{30,}/g,
	/\bglpat-[A-Za-z0-9_-]{20,}/g,
	/\bxox[abprs]-[A-Za-z0-9-]{10,}/g,
	/\bAKIA[0-9A-Z]{16}\b/g,
	/\bAIza[0-9A-Za-z_-]{35}/g,
	/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g,
];

/**
 * A field name that ends in a credential noun (password, clientSecret, accessToken, apiKey), so the
 * field holds the credential itself. A name that only contains one (refreshTokensCleaned,
 * apiKeyEnabled, tokenCount) describes something about credentials instead.
 */
const CREDENTIAL_NOUN =
	/(?:api[_-]?key|authorization|credentials?|encryption[_-]?key|password|private[_-]?key|secret|token)$/i;

/**
 * What a credential-named field may keep. Booleans and null carry no secret. A number is a count or
 * a flag when the name only mentions a credential, but it is the credential (a numeric PIN or
 * password) when the name ends in one.
 * @param key The field name, already known to match SENSITIVE_KEY.
 * @param child The field's value.
 * @returns Whether the value is stored as it is rather than replaced.
 */
function keepUnderCredentialKey(key: string, child: unknown): boolean {
	if (child === null || typeof child === 'boolean') return true;
	return typeof child === 'number' && !CREDENTIAL_NOUN.test(key);
}

/** An absolute URL inside free text, up to the next whitespace, quote or angle bracket. */
const URL_IN_TEXT = /\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>]+/gi;

/**
 * A URL without its userinfo, query and fragment, which is where credentials ride. The scheme,
 * host and path stay, so the row still says what was addressed.
 * @param match An absolute URL found in text.
 * @returns The URL reduced to scheme, host and path, or the text unchanged when it does not parse.
 */
function stripUrl(match: string): string {
	try {
		const url = new URL(match);
		return `${url.protocol}//${url.host}${url.pathname}`;
	} catch {
		return match;
	}
}

function sanitizeText(text: string, seen: WeakMap<object, unknown>): string {
	const trimmed = text.trim();
	if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
		try {
			const parsed: unknown = JSON.parse(trimmed);
			if (parsed !== null && typeof parsed === 'object') {
				return JSON.stringify(sanitizeValue(parsed, seen));
			}
		} catch {
			// Not JSON after all; it is scrubbed as text below.
		}
	}
	// Registered secrets are matched on the text as written, before any URL is shortened. A secret
	// registered as a whole URL (alerting.webhook.url) would otherwise lose its query first and
	// never match, and its credential-bearing path would be kept.
	let out = redactText(text).replace(URL_IN_TEXT, stripUrl);
	for (const pattern of PROVIDER_KEY_PATTERNS) out = out.replace(pattern, REDACTED);
	return out;
}

function sanitizeArray(value: unknown[], seen: WeakMap<object, unknown>): unknown[] {
	const clone: unknown[] = [];
	seen.set(value, clone);
	for (const child of value) clone.push(sanitizeValue(child, seen));
	return clone;
}

function sanitizeRecord(value: object, seen: WeakMap<object, unknown>): Record<string, unknown> {
	const clone: Record<string, unknown> = {};
	seen.set(value, clone);
	for (const [key, child] of Object.entries(value)) {
		// A credential-named field loses its value whatever its shape, apart from the flags and counts
		// keepUnderCredentialKey allows.
		const redact = SENSITIVE_KEY.test(key) && !keepUnderCredentialKey(key, child);
		clone[key] = redact ? REDACTED : sanitizeValue(child, seen);
	}
	return clone;
}

function sanitizeValue(value: unknown, seen: WeakMap<object, unknown>): unknown {
	if (typeof value === 'string') return sanitizeText(value, seen);
	if (value === null || typeof value !== 'object' || value instanceof Date) return value;
	const existing = seen.get(value);
	if (existing !== undefined) return existing;
	return Array.isArray(value) ? sanitizeArray(value, seen) : sanitizeRecord(value, seen);
}

/**
 * A copy of audit details with credentials removed: credential-named fields, provider key and JWT
 * shapes, Bearer tokens, secret assignments, registered configured secrets, and the userinfo,
 * query and fragment of every URL, including inside JSON-encoded strings. Numbers, booleans and
 * other identifiers are kept, except a number in a field named for a credential (a numeric PIN or
 * password), and the input is not modified.
 * @param value The details an audit row is about to store.
 * @returns The details to store instead.
 */
function sanitizeAuditDetails(value: unknown): unknown {
	return sanitizeValue(value, new WeakMap());
}

export { sanitizeAuditDetails };
