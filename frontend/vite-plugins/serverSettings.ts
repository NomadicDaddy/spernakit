/**
 * Where the backend listens and which port the frontend takes, as the backend and start.ts read it:
 * `config/<app>.json` over `backend/src/config/defaults.json`.
 *
 * The proxies used to read the defaults alone. A second checkout with ports of its own then served
 * its frontend there and sent every API request to the first checkout's backend.
 */
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

interface ServerSettings {
	backendPort?: number;
	frontendPort?: number;
	host?: string;
}

/**
 * The server settings of this checkout. A build has no `config/<app>.json` in an image, and then
 * the defaults hold.
 *
 * @param rootDir - The repository root
 * @param slug - The app's slug, which names its config file
 * @param defaults - The `server` section of defaults.json
 * @returns The settings, with the app's own values over the defaults
 */
function readServerSettings(
	rootDir: string,
	slug: string,
	defaults: ServerSettings = {},
): ServerSettings {
	const path = resolve(rootDir, 'config', `${slug}.json`);
	if (!existsSync(path)) return defaults;
	const text = readFileSync(path, 'utf8');
	let own: { server?: ServerSettings };
	try {
		own = JSON.parse(text) as { server?: ServerSettings };
	} catch {
		// The file holds credentials and the parser's message can quote it, so name only the file.
		throw new Error(`${path} is not valid JSON.`);
	}
	return { ...defaults, ...own.server };
}

export { readServerSettings };
