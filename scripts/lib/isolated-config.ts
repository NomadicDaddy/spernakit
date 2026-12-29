/**
 * A throwaway configuration for a gate that needs one but isn't testing it.
 *
 * initializeConfig() with no argument reads the checkout's own config/<slug>.json, creates it when
 * it's missing, and reads the split-secrets file beside it. A value set there can change a gate's
 * result, and the step's cache key covers neither file.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { initializeConfig } from '../../backend/src/config/configLoader.ts';
import { getAppSlug, loadDefaults } from '../../backend/src/config/configUtils.ts';

/**
 * Load the default configuration from a temp directory, which is gone again when this returns, with
 * the app's environment overrides dropped. The checkout's config is neither read nor created.
 */
function initializeIsolatedConfig(): void {
	const envPrefix = `${getAppSlug(loadDefaults()).toUpperCase().replace(/-/g, '_')}_`;
	for (const name of Object.keys(process.env)) {
		if (name.toUpperCase().startsWith(envPrefix)) delete process.env[name];
	}
	const configDir = mkdtempSync(join(tmpdir(), 'spernakit-isolated-config-'));
	try {
		initializeConfig(configDir);
	} finally {
		rmSync(configDir, { force: true, recursive: true });
	}
}

export { initializeIsolatedConfig };
