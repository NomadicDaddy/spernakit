/**
 * Child process of test-first-sign-ins.ts: a real start of the backend with the config in the given
 * directory, ended as soon as it listens, so the test can read everything a start writes.
 *
 * Usage: bun scripts/lib/first-sign-ins-probe.ts <config directory>
 */
import { startBackend } from '../../backend/src/app.ts';
import { closeDatabase } from '../../backend/src/db/index.ts';
import { logger } from '../../backend/src/utils/logger.ts';

// Even a console must not show the passwords.
process.stdout.isTTY = true;
const port = await startBackend(process.argv[2]);
console.log(`listening: ${String(port !== undefined)}`);
await closeDatabase();
logger.flush();
process.exit(0);
