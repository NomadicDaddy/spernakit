/**
 * The reading of `smokestack.json`'s values, shared by the config and the step cache's part of it,
 * and of the package name a step's onlyIn is checked against. Every refusal names the file and the
 * place in it, and is a ConfigError: the run is refused before any step starts.
 *
 * smokestack owns this file and delivers it with `bun run shared-core:write`. Change it in
 * smokestack; every repository that takes it holds a byte-identical copy.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** The file's name. Where it is read from is config.ts's to say. */
export const CONFIG_FILE = 'smokestack.json';

/** package.json's name at `root`, or null when there is no file, no name, or no valid JSON. */
export function readPackageName(root: string): null | string {
	try {
		const parsed = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
			name?: unknown;
		};
		return typeof parsed.name === 'string' ? parsed.name : null;
	} catch {
		return null;
	}
}

export class ConfigError extends Error {}

export function fail(message: string): never {
	throw new ConfigError(`${CONFIG_FILE}: ${message}`);
}

export function asObject(
	raw: unknown,
	where: string,
	allowed: readonly string[],
): Record<string, unknown> {
	if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
		fail(`${where} must be an object.`);
	}
	const object = raw as Record<string, unknown>;
	for (const key of Object.keys(object)) {
		if (!allowed.includes(key)) fail(`${where} has an unknown key '${key}'.`);
	}
	return object;
}

export function asText(raw: unknown, where: string): string {
	if (typeof raw !== 'string' || raw.trim().length === 0) {
		fail(`${where} must be a non-empty string.`);
	}
	return raw;
}

/** A list of non-empty strings. Absent is an empty list; present and empty is refused. */
export function asTextList(raw: unknown, where: string): string[] {
	if (raw === undefined) return [];
	if (!Array.isArray(raw) || raw.length === 0) fail(`${where} must be a non-empty list.`);
	return raw.map((item, index) => asText(item, `${where}[${index}]`));
}

/** A boolean. Absent is false. */
export function asFlag(raw: unknown, where: string): boolean {
	if (raw === undefined) return false;
	if (typeof raw !== 'boolean') fail(`${where} must be true or false.`);
	return raw;
}

/** A step's command: a non-empty list of non-empty strings. Absent is refused. */
export function asRun(raw: unknown, where: string): string[] {
	if (!Array.isArray(raw) || raw.length === 0) fail(`${where} must be a non-empty list.`);
	return raw.map((item, index) => asText(item, `${where}[${index}]`));
}

/** What a step does when its gate reports a skip (gate.ts). Absent is 'skip'. */
export function asOnSkip(raw: unknown, where: string): 'fail' | 'skip' {
	if (raw === undefined || raw === 'skip') return 'skip';
	if (raw !== 'fail') fail(`${where} must be "skip" or "fail".`);
	return 'fail';
}
