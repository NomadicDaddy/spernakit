/**
 * Sanitizes the disposable execution path for the auth fixture (auth-ordering-fixture.ts).
 *
 * configSecrets.ts is the only place the application reads environment variables for config
 * values, always through slug-derived names. The disposable fixture deletes exactly those names
 * from its own process before the config loads, so a disposable boot cannot consume inherited
 * shell inputs, whatever the surrounding environment carries. The name list is configSecrets.ts's
 * own, so the two cannot drift. Deleting a key reads no value, and nothing here prints one.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { SECRET_ENV_SUFFIXES } from '../../backend/src/config/configSecrets.ts';

/**
 * The app slug, read from the tracked defaults file; never a private value.
 *
 * @param repoRoot - The repository root whose backend/src/config/defaults.json names the slug.
 * @returns The slug the config loader derives secret environment names from.
 */
function readSlug(repoRoot: string): string {
	const defaults = JSON.parse(
		readFileSync(join(repoRoot, 'backend', 'src', 'config', 'defaults.json'), 'utf8'),
	) as { app: { slug: string } };
	return defaults.app.slug;
}

/**
 * Delete every slug-derived secret environment name this process carries, reading no values.
 *
 * @param repoRoot - The repository root, for the slug.
 */
function sanitizeDisposableEnvironment(repoRoot: string): void {
	const prefix = readSlug(repoRoot).toUpperCase().replace(/-/g, '_');
	for (const suffix of SECRET_ENV_SUFFIXES) {
		delete process.env[`${prefix}_${suffix}`];
	}
}

export { readSlug, sanitizeDisposableEnvironment };
