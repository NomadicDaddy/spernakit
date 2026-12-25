/**
 * Emit one real rotated-file log from the caller's working directory. With --rolls, small files that
 * fill up several times, of which two old ones are kept.
 */
import { parseArgs } from 'node:util';

import { appConfigSchema } from '../../backend/src/config/configSchema.ts';
import { loadDefaults } from '../../backend/src/config/configUtils.ts';
import { createLoggerForConfig } from '../../backend/src/utils/logger.ts';

const { values } = parseArgs({
	args: process.argv.slice(2),
	options: { file: { type: 'string' }, rolls: { type: 'boolean' } },
	strict: true,
});
const configuredPath = values.file;
if (!configuredPath) throw new Error('A fixture log path is required');

const parsed = appConfigSchema.safeParse(loadDefaults());
if (!parsed.success) throw new Error('Fixture defaults must satisfy the application schema');
const config = parsed.data;
config.server.nodeEnv = 'production';
config.logging.file.enabled = true;
config.logging.file.path = configuredPath;

if (values.rolls) {
	config.logging.file.maxFiles = 2;
	config.logging.file.maxSize = '1k';
}

const logger = createLoggerForConfig(config);

function flush(): Promise<void> {
	return new Promise((resolve, reject) => {
		logger.flush((error) => {
			if (error) reject(error);
			else resolve();
		});
	});
}

for (let roll = 0; values.rolls && roll < 5; roll++) {
	logger.info('x'.repeat(1500));
	await flush();
	// The transport opens the next file, and deletes old ones, after the write.
	await Bun.sleep(150);
}
logger.info('logger working-directory fixture');
await flush();
