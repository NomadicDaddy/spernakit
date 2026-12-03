/**
 * Sanitizes the disposable execution path for the auth fixture (auth-ordering-fixture.ts).
 *
 * configSecrets.ts is the only place the application reads environment variables for config
 * values, always through slug-derived names. The disposable fixture deletes exactly those names
 * from its own process before the config loads, so a disposable boot cannot consume inherited
 * shell inputs, whatever the surrounding environment carries. The name list is configSecrets.ts's
 * own, so the two cannot drift. Deleting a key reads no value, and nothing here prints one.
 *
 * An override config directory must also be scratch: the loader reads split secrets from it and
 * can create files in it, so the checkout's own config/ is refused under any spelling of its path.
 */
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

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

/**
 * The path with every existing part resolved through junctions, symlinks and short names, and the
 * parts that do not exist yet appended. Windows paths compare case-insensitively, so they fold.
 */
function canonicalPath(path: string): string {
	let existing = resolve(path);
	const missing: string[] = [];
	while (!existsSync(existing) && dirname(existing) !== existing) {
		missing.unshift(basename(existing));
		existing = dirname(existing);
	}
	const real = join(realpathSync.native(existing), ...missing);
	return process.platform === 'win32' ? real.toLowerCase() : real;
}

/**
 * Refuse an override config directory that is the checkout's config/ or lies inside it, before the
 * loader can read or write there. Aliases resolve first, so a junction or a differently cased path
 * to the same directory is refused too.
 *
 * @param repoRoot - The checkout whose config/ is protected.
 * @param configDir - The absolute override the caller asked for.
 */
function assertScratchConfigDir(repoRoot: string, configDir: string): void {
	const fromCheckout = relative(
		canonicalPath(join(repoRoot, 'config')),
		canonicalPath(configDir),
	);
	const inside =
		fromCheckout === '' ||
		(fromCheckout !== '..' &&
			!fromCheckout.startsWith(`..${sep}`) &&
			!isAbsolute(fromCheckout));
	if (inside) {
		throw new Error(`startFixture: configDir must not be the checkout's config/: ${configDir}`);
	}
}

export { assertScratchConfigDir, readSlug, sanitizeDisposableEnvironment };
