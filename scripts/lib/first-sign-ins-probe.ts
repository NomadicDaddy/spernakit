/**
 * Child process of test-first-sign-ins.ts: the app's own first-start seed on an existing database
 * file, so the test can read everything a real start writes to its console and its log.
 *
 * Usage: bun scripts/lib/first-sign-ins-probe.ts <database file> <folder>
 */
import { getConfig, initializeConfig } from '../../backend/src/config/configLoader.ts';
import { runAutoSeed } from '../../backend/src/db/autoSeed.ts';
import { closeDatabase, initializeDatabase } from '../../backend/src/db/index.ts';
import { configureLogger } from '../../backend/src/utils/logger.ts';

const [dbPath = '', folder = ''] = process.argv.slice(2);
initializeConfig();
const config = getConfig();
config.logging.file.enabled = false;
config.security.bcryptRounds = 4;
config.security.firstSignInsFolder = folder;
config.server.nodeEnv = 'production';
configureLogger(config);
// Even a console must not show them.
process.stdout.isTTY = true;
initializeDatabase(dbPath);
try {
	runAutoSeed(config);
} catch (err) {
	console.error(err instanceof Error ? err.message : err);
	process.exitCode = 1;
} finally {
	await closeDatabase();
}
