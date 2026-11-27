#!/usr/bin/env bun
/**
 * Fixture for scripts/test-error-log-wiring.ts. Not part of the application.
 *
 * Runs as the child of a spawn wired the way start.ts and dev-with-logs.ts wire a server: stdout
 * to `logs/<name>.log`, stderr to `logs/<name>.error.log`. It writes one info entry, one error
 * entry carrying a secret-shaped field, and one raw stderr line, then exits once the pino transport
 * threads have had time to flush. The gate reads both files back and asserts where each landed.
 *
 * The mode argument selects the logger configuration to exercise, so one gate can cover a mode the
 * process running it is not itself configured for.
 */
import { argv, exit, stderr } from 'node:process';

import type { AppConfig } from '../../../backend/src/config/configSchema.ts';

import { initializeConfig } from '../../../backend/src/config/configLoader.ts';
import { configLogger } from '../../../backend/src/config/configLogger.ts';
import { createLoggerForConfig } from '../../../backend/src/utils/logger.ts';
import { registerLogSecretValues } from '../../../backend/src/utils/logSecretRedaction.ts';

/**
 * How long the probe waits for the transport to drain before it gives up and reports a stall.
 *
 * It is a stall detector, not a budget: the flush callback below ends the process as soon as the
 * worker has taken everything, so a healthy run never spends this.
 */
const FLUSH_DEADLINE_MS = 30_000;

/** Time for the worker's own sinks to reach disk once the stream has drained into it. */
const SETTLE_MS = 250;

const mode = argv[2] ?? 'dev';
const marker = argv[3] ?? 'PROBE';
const rollPath = argv[4] ?? '';

const configuredSecret = `${marker}-configured\nsecret/%`;
const escapedSecret = JSON.stringify(configuredSecret).slice(1, -1);
const encodedSecret = encodeURIComponent(configuredSecret);
const bearerToken = `${marker}.bearer-token.signature`;
const assignmentSecret = `${marker}-assignment-secret`;
const splitSecret = `${marker}-split-file-value`;
const shortSecret = 'q7!';
/** Logged as a Date and a URL; each must reach the destination as its own string form. */
const PROBE_DATE = '2026-11-27T00:00:00.000Z';
const PROBE_URL = 'https://example.test/probe-path?view=1';
/** A URL carrying credentials: its href arrives, without the username or the password. */
const credentialUrl = `https://${marker}-url-user:${marker}-URL-PASS@example.test/hook`;
/**
 * A webhook registered whole as a secret, the way configLoader registers alerting.webhook.url, with
 * its credential in the userinfo and the path. It must be matched before its userinfo is dropped.
 */
const registeredWebhook = `https://hook-user:${marker}-HOOKPASS@hooks.example.test/services/${marker}-WEBHOOK-PATH`;
/**
 * The same kind of webhook registered in a spelling a URL object normalizes (upper-case scheme and
 * host, explicit default port), so its logged href differs from what was registered.
 */
const unnormalizedWebhook = `HTTPS://norm-user:${marker}-NORMPASS@Hooks.Example.TEST:443/services/${marker}-NORM-PATH`;

const base = initializeConfig();

function configForMode(): AppConfig {
	if (mode === 'dev') {
		return {
			...base,
			security: { ...base.security, cookieSecret: configuredSecret },
			server: { ...base.server, nodeEnv: 'development' },
		};
	}

	const file =
		mode === 'prod-file'
			? { enabled: true, maxFiles: 2, maxSize: '10M', path: rollPath }
			: { ...base.logging.file, enabled: false };

	return {
		...base,
		logging: { ...base.logging, file },
		security: { ...base.security, cookieSecret: configuredSecret },
		server: { ...base.server, nodeEnv: 'production' },
	};
}

registerLogSecretValues(
	{ provider: { opaqueValues: [shortSecret, splitSecret] } },
	{ includeEveryString: true },
);
registerLogSecretValues({ alerting: { webhook: { url: registeredWebhook } } });
registerLogSecretValues({ alerting: { webhook: { url: unnormalizedWebhook } } });
const logger = createLoggerForConfig(configForMode());

const cause = new Error(`${marker}-error-cause ${configuredSecret}`);
cause.stack = `Error: ${marker}-error-cause ${configuredSecret}\n    at probe-cause`;
const loggedError = new Error(`${marker}-error-message ${configuredSecret}`, { cause });
loggedError.stack = `Error: ${marker}-error-stack ${configuredSecret}\n    at probe-error`;
// An error nested at depth 3 carrying secret-named own properties that pino's path lists do not
// name, the way request errors carry their config: only the scrub hook's key rule reaches them.
const nestedError = Object.assign(new Error(`${marker}-nested-error`), {
	apiToken: `${marker}-ERROR-TOKEN`,
	clientSecret: `${marker}-ERROR-SECRET`,
	errorLabel: `${marker}-error-label`,
});

logger.info({ category: 'probe' }, `${marker} info entry`);
configLogger.info(
	{ bootstrapText: `${marker}-bootstrap ${configuredSecret}` },
	`${marker} bootstrap entry ${configuredSecret}`,
);
logger.error(
	{
		array: [`${marker}-array ${configuredSecret}`],
		// Neither key names a secret, so these two exercise the Bearer and assignment text rules
		// rather than the secret-key rule.
		assignmentText: `${marker}-assignment token=${assignmentSecret}`,
		bearerLabel: `${marker}-bearer`,
		callbackUrl: new URL(credentialUrl),
		category: 'probe',
		// Counts under keys that name no secret, as the token cleanup task logs them: they must arrive.
		cleanupCounts: { refreshCleaned: 4, resetCleaned: 5 },
		// Unregistered values under secret-named keys deeper than pino's paths reach: depth 3, and
		// inside an array element. Only the key rule in the scrub hook can censor them.
		deepObject: {
			level2: {
				err: nestedError,
				label: `${marker}-deep`,
				password: `${marker}-DEEP-SECRET`,
			},
		},
		err: loggedError,
		escapedText: `${marker}-escaped ${escapedSecret}`,
		genericObject: { nested: `${marker}-generic ${configuredSecret}` },
		headerText: `Bearer ${bearerToken}`,
		occurredAt: new Date(PROBE_DATE),
		password: `${marker}-PLAINTEXT`,
		probeUrl: new URL(PROBE_URL),
		sessions: [{ label: `${marker}-in-array`, token: `${marker}-ARRAY-SECRET` }],
		shortText: `${marker}-short ${shortSecret}`,
		splitText: `${marker}-split ${splitSecret}`,
		uriText: `${marker}-uri ${encodedSecret}`,
		webhookUrl: new URL(registeredWebhook),
		webhookUrlNormalized: new URL(unnormalizedWebhook),
	},
	`${marker} error entry ${configuredSecret}`,
);
logger.error({ category: 'probe' }, `${marker}-format %s`, configuredSecret);
stderr.write(`${marker} raw stderr line\n`);

/**
 * Wait for the transport to drain rather than for a fixed number of milliseconds.
 *
 * A pino transport writes from a worker thread, and the worker has to load its target modules
 * before it can write anything at all. On a cold module cache, which is what the first run after a
 * package install has, that start costs more than every write in this probe put together, and a
 * probe that exits on a timer exits with the whole batch still queued. Nothing reached either log
 * and nothing reached the rotated file, so the gate read a cold cache as a wiring regression, in
 * the one mode whose targets include a third-party transport. Flushing waits for the worker
 * instead of racing it.
 */
const stalled = setTimeout(() => {
	console.error(`${marker} transport did not drain`);
	exit(1);
}, FLUSH_DEADLINE_MS);

logger.flush(() => {
	clearTimeout(stalled);
	setTimeout(() => {
		exit(0);
	}, SETTLE_MS);
});
