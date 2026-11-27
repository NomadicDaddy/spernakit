import type { LogFn, LoggerOptions } from 'pino';

const ASSIGNMENT =
	/((?:api[_-]?key|authorization|credential|encryption[_-]?key|password|private[_-]?key|secret|token)\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,]+)/gi;
const BEARER = /(bearer\s+)[A-Za-z0-9._~+/=-]+/gi;
const REDACTED = '[REDACTED]';
const SENSITIVE_KEY =
	/(?:api[_-]?key|authorization|credential|encryption[_-]?key|password|private[_-]?key|secret|token)/i;
// Config strings whose key names nothing secret but whose value can embed a credential.
const SENSITIVE_PATHS = new Set(['alerting.webhook.url', 'database.url']);

const registeredSecrets = new Set<string>();
let sortedSecrets: readonly string[] = [];

interface SecretRegistrationOptions {
	/** Split-secrets files treat every string leaf as secret, regardless of its key name. */
	includeEveryString?: boolean;
}

/**
 * The canonical href of a configured absolute URL, when it differs from the configured spelling.
 * A logged URL object carries its normalized href (lower-cased scheme and host, default port
 * dropped), so a registered URL is also registered in that form (Roger #68996).
 * @param value A registered value.
 * @returns The canonical href, or undefined when the value is no absolute URL or is already canonical.
 */
function canonicalUrl(value: string): string | undefined {
	if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) return undefined;
	try {
		const href = new URL(value).href;
		return href === value ? undefined : href;
	} catch {
		return undefined;
	}
}

function addVariants(value: string): void {
	if (value.length === 0) return;
	const canonical = canonicalUrl(value);
	if (canonical !== undefined) addVariants(canonical);
	const variants = [value, JSON.stringify(value).slice(1, -1)];
	try {
		const encoded = encodeURIComponent(value);
		variants.push(
			encoded,
			encoded.replace(/%[0-9A-F]{2}/g, (match) => match.toLowerCase()),
		);
	} catch {
		// A lone UTF-16 surrogate cannot be URI-encoded; the raw and JSON forms still remain covered.
	}
	for (const variant of variants) {
		if (variant.length > 0) registeredSecrets.add(variant);
	}
}

function collectSecretValues(
	value: unknown,
	includeEveryString: boolean,
	path = '',
	seen = new WeakSet<object>(),
): void {
	if (typeof value === 'string') {
		if (includeEveryString) addVariants(value);
		return;
	}
	if (value === null || typeof value !== 'object') return;
	if (seen.has(value)) return;
	seen.add(value);

	if (Array.isArray(value)) {
		for (const child of value) collectSecretValues(child, includeEveryString, path, seen);
		return;
	}

	for (const [key, child] of Object.entries(value)) {
		const childPath = path ? `${path}.${key}` : key;
		if (typeof child === 'string') {
			if (includeEveryString || SENSITIVE_KEY.test(key) || SENSITIVE_PATHS.has(childPath)) {
				addVariants(child);
			}
			continue;
		}
		collectSecretValues(child, includeEveryString, childPath, seen);
	}
}

/**
 * Add configured values to the process-wide denylist without ever returning or logging them.
 * @param value
 * @param options
 */
function registerLogSecretValues(value: unknown, options: SecretRegistrationOptions = {}): void {
	collectSecretValues(value, options.includeEveryString ?? false);
	sortedSecrets = [...registeredSecrets].sort((left, right) => right.length - left.length);
}

/**
 * Censor registered configured secrets, Bearer tokens and secret assignments in a string. The log
 * hooks apply it to every logged string; the audit sanitizer applies it before a row is stored.
 * @param text The string to censor.
 * @returns The string with each match replaced by the redaction marker.
 */
function redactText(text: string): string {
	let redacted = text;
	for (const secret of sortedSecrets) redacted = redacted.split(secret).join(REDACTED);
	return redacted.replace(BEARER, `$1${REDACTED}`).replace(ASSIGNMENT, `$1${REDACTED}`);
}

/** An error's own text fields: scrubbed as text, never redacted whole by their key name. */
const ERROR_TEXT_KEYS: ReadonlySet<string> = new Set(['message', 'name', 'stack']);

/**
 * The logged form of one of an error's own properties. Errors carry request config and credentials
 * as own properties (err.token, err.clientSecret), at any depth a log call nests them, so the same
 * secret-key rule as for plain objects applies here (Morticia #68991).
 * @param key The property's name.
 * @param value The property's value.
 * @param seen Values already cloned in this log call.
 * @returns The redaction marker for a secret-named property, otherwise the scrubbed value.
 */
function scrubErrorProperty(key: string, value: unknown, seen: WeakMap<object, unknown>): unknown {
	if (!ERROR_TEXT_KEYS.has(key) && SENSITIVE_KEY.test(key)) return redactSecretKeyValue(value);
	return scrubLogValue(value, seen);
}

function scrubError(error: Error, seen: WeakMap<object, unknown>): Error {
	// A DOMException keeps name, message and stack in accessors bound to the real instance, so a
	// clone made from its prototype throws on the first read of any of them. That turned a logged
	// DataCloneError into a second crash inside the handler reporting the first. Such an error is
	// cloned as a plain Error carrying those three by value.
	const detached = error instanceof DOMException;
	const clone = Object.create(detached ? Error.prototype : Object.getPrototypeOf(error)) as Error;
	seen.set(error, clone);
	if (detached) {
		for (const key of ['name', 'message', 'stack'] as const) {
			Object.defineProperty(clone, key, {
				configurable: true,
				enumerable: false,
				value: scrubLogValue(error[key], seen),
				writable: true,
			});
		}
	}
	for (const key of Object.getOwnPropertyNames(error)) {
		const descriptor = Object.getOwnPropertyDescriptor(error, key);
		if (!descriptor || !('value' in descriptor)) continue;
		Object.defineProperty(clone, key, {
			...descriptor,
			value: scrubErrorProperty(key, descriptor.value, seen),
		});
	}
	return clone;
}

/**
 * Values whose own enumerable properties are not their content. Rebuilding them from Object.entries
 * logged a Date as {} and a Buffer as an index map, so they are passed through as they are and
 * serialize themselves when the line is written (toJSON, or a typed array's elements).
 * @param value The object to classify.
 * @returns True for a Date, Buffer, typed array or DataView.
 */
function isOpaqueValue(value: object): boolean {
	return value instanceof Date || ArrayBuffer.isView(value);
}

/**
 * Whether a text holds any registered secret, in any registered spelling.
 * @param text The text to search.
 * @returns True when a registered secret occurs in it.
 */
function holdsRegisteredSecret(text: string): boolean {
	return sortedSecrets.some((secret) => text.includes(secret));
}

/**
 * A URL is logged as its href string, not passed through: pino's `*.password` redact path reads a
 * URL's own `password` getter on a copy it makes, which throws and takes the log call down with it.
 * The username and password are removed from a copy of the URL itself, and that safe href is what
 * goes through redactText. A secret that only the full canonical href holds (one registered as a
 * whole URL, such as alerting.webhook.url, which canonicalUrl also registers in this form) would no
 * longer match once the userinfo is gone, so such a URL is censored whole (Roger #68992, #68996).
 * @param url The URL to log.
 * @returns The censored href without credentials, or the redaction marker.
 */
function scrubUrl(url: URL): string {
	const safe = new URL(url.href);
	safe.username = '';
	safe.password = '';
	if (holdsRegisteredSecret(url.href) && !holdsRegisteredSecret(safe.href)) return REDACTED;
	return redactText(safe.href);
}

/**
 * The logged form of a value under a secret-named key. Pino's redact paths only reach fixed depths,
 * so this is what censors a password or token nested deeper or inside an array element.
 * @param value The value found under a key matching SENSITIVE_KEY.
 * @returns The redaction marker, or the value itself when it is null or undefined.
 */
function redactSecretKeyValue(value: unknown): unknown {
	if (value === null || value === undefined) return value;
	return REDACTED;
}

function scrubObject(value: object, seen: WeakMap<object, unknown>): Record<string, unknown> {
	const clone: Record<string, unknown> = {};
	seen.set(value, clone);
	for (const [key, child] of Object.entries(value)) {
		clone[key] = SENSITIVE_KEY.test(key)
			? redactSecretKeyValue(child)
			: scrubLogValue(child, seen);
	}
	return clone;
}

function scrubLogValue(value: unknown, seen: WeakMap<object, unknown>): unknown {
	if (typeof value === 'string') return redactText(value);
	if (value === null || typeof value !== 'object') return value;
	const existing = seen.get(value);
	if (existing !== undefined) return existing;
	if (value instanceof Error) return scrubError(value, seen);
	if (value instanceof URL) return scrubUrl(value);
	if (isOpaqueValue(value)) return value;
	if (Array.isArray(value)) {
		const clone: unknown[] = [];
		seen.set(value, clone);
		for (const child of value) clone.push(scrubLogValue(child, seen));
		return clone;
	}
	return scrubObject(value, seen);
}

function scrubLogArguments(args: Parameters<LogFn>): Parameters<LogFn> {
	const seen = new WeakMap<object, unknown>();
	return args.map((argument) => scrubLogValue(argument, seen)) as Parameters<LogFn>;
}

const LOG_SECRET_REDACTION_HOOKS: NonNullable<LoggerOptions['hooks']> = {
	logMethod(args, method) {
		method.apply(this, scrubLogArguments(args));
	},
};

export { LOG_SECRET_REDACTION_HOOKS, REDACTED, redactText, registerLogSecretValues, SENSITIVE_KEY };
