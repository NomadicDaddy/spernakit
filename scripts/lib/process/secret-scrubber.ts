import fs from 'node:fs';
import path from 'node:path';

const SECRET_KEY =
	/(?:api[_-]?key|credential|encryption[_-]?key|password|private[_-]?key|secret|token)/i;
const ASSIGNMENT =
	/((?:api[_-]?key|authorization|credential|password|secret|token)\s*[:=]\s*["']?)([^\s,"']+)/gi;
const BEARER = /(bearer\s+)[A-Za-z0-9._~+/=-]+/gi;
/** The end of complete lines whose secret, by the two rules above, stands on a line still to come. */
const OPEN_END =
	/(?:(?:api[_-]?key|authorization|credential|password|secret|token)\s*[:=]|bearer)\s+$/i;
const REDACTED = '[REDACTED]';

function collectObjectSecrets(value: unknown, includeEveryString = false): string[] {
	if (Array.isArray(value)) {
		return value.flatMap((item) => collectObjectSecrets(item, includeEveryString));
	}
	if (value === null || typeof value !== 'object') return [];

	return Object.entries(value).flatMap(([key, child]) => {
		if (typeof child === 'string') {
			return (includeEveryString || SECRET_KEY.test(key)) && child.length >= 4 ? [child] : [];
		}
		return collectObjectSecrets(child, includeEveryString);
	});
}

function escapedVariants(value: string): string[] {
	const json = JSON.stringify(value).slice(1, -1);
	const encoded = encodeURIComponent(value);
	return [...new Set([encoded, json, value])].filter((item) => item.length >= 4);
}

/** Collect exact configured secret values without returning their names or writing their values. */
function collectConfiguredSecrets(repoRoot: string, config: unknown): string[] {
	const values = collectObjectSecrets(config);
	const configDir = path.join(repoRoot, 'config');
	if (fs.existsSync(configDir)) {
		for (const filename of fs.readdirSync(configDir)) {
			if (!filename.endsWith('.secrets.json')) continue;
			try {
				const parsed = JSON.parse(
					fs.readFileSync(path.join(configDir, filename), 'utf8'),
				) as unknown;
				values.push(...collectObjectSecrets(parsed, true));
			} catch {
				// The application's config loader reports malformed secret files. Logging still starts with
				// the valid values already collected; this helper never prints secret-file contents.
			}
		}
	}
	for (const [key, value] of Object.entries(process.env)) {
		if (value && value.length >= 4 && SECRET_KEY.test(key)) values.push(value);
	}
	return [...new Set(values.flatMap(escapedVariants))].sort((a, b) => b.length - a.length);
}

function redactText(text: string, secrets: readonly string[]): string {
	let redacted = text;
	for (const secret of secrets) redacted = redacted.split(secret).join(REDACTED);
	return redacted.replace(BEARER, `$1${REDACTED}`).replace(ASSIGNMENT, (match, prefix, value) => {
		return /^\[redacted\]$/i.test(String(value)) ? match : `${String(prefix)}${REDACTED}`;
	});
}

/**
 * Stateful text scrubber. It gives out each line as soon as the line is complete, so that the short
 * message of a server that then waits is seen at once. The rest stays until more text arrives. So do
 * lines that hold a part of a secret with a line break in it, and lines that end in "password:" or
 * the like, because the value can follow on the next line.
 */
class SecretScrubber {
	private readonly decoder = new TextDecoder();
	/** Only a secret with a line break can be cut in two at the end of a line. */
	private readonly multiline: readonly string[];
	private readonly secrets: readonly string[];
	private pending = '';

	constructor(secrets: readonly string[]) {
		this.secrets = secrets;
		this.multiline = secrets.filter((value) => value.includes('\n'));
	}

	push(chunk: Uint8Array): string {
		this.pending += this.decoder.decode(chunk, { stream: true });
		const end = this.safeEnd();
		const ready = this.pending.slice(0, end);
		this.pending = this.pending.slice(end);
		return redactText(ready, this.secrets);
	}

	/** The end of the last complete line after which nothing goes on that began before it. */
	private safeEnd(): number {
		let end = this.pending.lastIndexOf('\n') + 1;
		let start = this.unfinishedFrom(end);
		while (start !== -1) {
			end = start === 0 ? 0 : this.pending.lastIndexOf('\n', start - 1) + 1;
			start = this.unfinishedFrom(end);
		}
		return end;
	}

	/** Where something begins that a cut at `end` would take apart, or -1. */
	private unfinishedFrom(end: number): number {
		const open = this.pending.slice(0, end).search(OPEN_END);
		if (open !== -1) return open;
		for (let start = end - 1; start >= 0; start--) {
			const isCut = this.multiline.some((secret) => {
				const seen = this.pending.slice(start, start + secret.length);
				return start + secret.length > end && secret.startsWith(seen);
			});
			if (isCut) return start;
		}
		return -1;
	}

	finish(): string {
		this.pending += this.decoder.decode();
		const ready = redactText(this.pending, this.secrets);
		this.pending = '';
		return ready;
	}
}

export { collectConfiguredSecrets, redactText, SecretScrubber };
