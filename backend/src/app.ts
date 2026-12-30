import { Elysia } from 'elysia';
import { existsSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

import { initializeConfig } from './config/configLoader.ts';
import { projectRoot } from './config/configUtils.ts';
import { assertDbUnderDataDir } from './config/databaseLocation.ts';
import { resolveMaxRequestBodySize } from './config/requestBodyLimit.ts';
import { HTTP_STATUS } from './constants/httpStatus.ts';
import { createApiApp } from './create-api-app.ts';
import { runAutoMigrations } from './db/autoMigrate.ts';
import { resetDevPasswordsIfDev, runAutoSeed } from './db/autoSeed.ts';
import { closeDatabase, initializeDatabase, validatePgConnection } from './db/index.ts';
import { stopRateLimitCleanup } from './plugins/rateLimit/index.ts';
import { securityTxtRoutes } from './routes/securityTxt.ts';
import { seedAppFeatureDefaults } from './routes/settings/app-features.ts';
import { setBunServer, validateWsMaxPayload, wsRoutes } from './routes/ws/index.ts';
import { removeLeftoverReplacement } from './services/backup/backupReplacement.ts';
import { closeReadOnlyClient } from './services/databaseAdminService.ts';
import {
	initializeMetricsService,
	measureEventLoopLatency,
	stopEventLoopLatencyTimer,
} from './services/metricsService.ts';
import { cleanupExpiredRateLimitEntries } from './services/rateLimitService.ts';
import {
	initializeScheduler,
	registerBuiltInTasks,
	stopScheduler,
	waitForRunningTasks,
} from './services/schedulerService.ts';
import { closeAllConnections } from './services/websocketService.ts';
import {
	internalError,
	notFoundError,
	RESOURCE_ERROR_CODES,
	SERVER_ERROR_CODES,
} from './utils/errorResponse.ts';
import { configureLogger, logger } from './utils/logger.ts';

// Process-level error handlers - installed early to catch startup errors.
// Both fatal handlers flush the pino logger before exit so stack traces reach
// the log file even when an async transport is configured.
process.on('uncaughtException', (error) => {
	logger.fatal({ err: error }, 'Uncaught exception - process will exit');
	logger.flush?.();
	process.exit(1);
});
process.on('unhandledRejection', (reason) => {
	logger.fatal({ err: reason }, 'Unhandled promise rejection - process will exit');
	logger.flush?.();
	process.exit(1);
});
process.on('beforeExit', (code) => {
	logger.info({ code }, 'backend beforeExit');
	logger.flush?.();
});

let app!: {
	server: { port: number | undefined; stop: () => Promise<void> | void } | null;
};

async function createApp(
	configDirOverride?: string,
): Promise<{ server: { port: number | undefined; stop: () => Promise<void> | void } | null }> {
	// Initialize config
	const config = initializeConfig(configDirOverride);
	configureLogger(config);
	validateWsMaxPayload();

	// Initialize database
	const dbDialect = config.database.dialect;
	const dbUrl = config.database.url;

	if (dbDialect === 'postgres') {
		initializeDatabase(dbUrl, 'postgres', config.database.ssl);
		await validatePgConnection();
	} else {
		// ASSERT-010: the resolved DB file MUST live under the project-root data/
		// directory. Fail fast on a misconfigured database.url before any file is
		// created under backend/data/ or elsewhere.
		const dbLocation = assertDbUnderDataDir(config.database, projectRoot);
		if (!dbLocation.ok) {
			logger.fatal(dbLocation.message);
			logger.flush?.();
			process.exit(1);
		}

		const dbPath = dbUrl.startsWith('file:') ? dbUrl.substring(5) : dbUrl;
		const absoluteDbPath = resolve(
			projectRoot,
			dbPath.startsWith('./') ? dbPath.substring(2) : dbPath,
		);

		// Ensure the data/ directory exists
		const dataDir = dirname(absoluteDbPath);
		if (!existsSync(dataDir)) {
			mkdirSync(dataDir, { mode: 0o700, recursive: true });
		}

		// Auto-run pending migrations on startup (handles fresh installs and upgrades). No existsSync
		// gate here: the runner treats a folder that does not exist as nothing to do, and one it
		// cannot inspect as an error, so an unreadable folder never passes as "no migrations". It runs
		// before the application opens the database, so a failed upgrade can put the backup back.
		const migrationsDir = resolve(projectRoot, 'backend', 'drizzle');
		removeLeftoverReplacement(absoluteDbPath);
		runAutoMigrations(absoluteDbPath, migrationsDir);
		initializeDatabase(absoluteDbPath, 'sqlite', undefined, config.database.busyTimeoutMs);

		// Auto-seed when users table is empty (fresh installs)
		runAutoSeed(config);

		// Dev-only: reset seed-user passwords to documented values on every startup.
		// Safety net for password drift — no-op in production.
		resetDevPasswordsIfDev(config);
	}

	// Seed app feature defaults once at startup (not per-request)
	seedAppFeatureDefaults();

	// Flush expired rate limit entries so stale lockouts from a previous run don't persist
	if (dbDialect === 'sqlite') {
		const purged = cleanupExpiredRateLimitEntries();
		if (purged > 0) {
			logger.info({ purged }, 'Flushed expired rate-limit entries on startup');
		}
	}

	// Load the saved request count before the first request can add to it, and before an overdue
	// metrics run at startup can write it back.
	initializeMetricsService();

	// Create API routes with /api/v1 prefix (versioned API). Swagger docs are served in
	// development only, and swaggerDocs.ts is imported dynamically so production never loads
	// swagger or the zod it carries (swagger-dev-only-loading).
	const apiApp = createApiApp(
		config.server.nodeEnv === 'development'
			? { docs: (await import('./swaggerDocs.ts')).swaggerDocs() }
			: {},
	);

	// Root app: mounts API routes and WebSocket at root level
	// Registration order below is load-bearing; see the comment on .onError.
	// The transport ceiling is kept above storage.maxFileSize so an oversize upload is answered
	// by the route with a described 400 rather than by the connection closing mid-body.
	// See config/requestBodyLimit.ts.
	const elysiaApp = new Elysia({
		serve: {
			maxRequestBodySize: resolveMaxRequestBodySize(
				config.server.maxRequestBodySize,
				config.storage.maxFileSize,
			),
		},
	})
		.use(apiApp)
		// Root-level error handler for surfaces outside the /api/v1 chain (ws upgrade,
		// security.txt, unmatched paths). Returns the standard error envelope without
		// leaking internal error messages.
		//
		// This MUST be registered after .use(apiApp) and before the root's own routes.
		// An Elysia error handler swallows errors from every plugin mounted after it,
		// so registering this first made it — not the /api/v1 handler in
		// create-api-app.ts — answer every API failure: request-body validation came
		// back as a 500 SERVER_INTERNAL_ERROR with no requestId, logged at ERROR level,
		// instead of a 400 VALIDATION_FAILED logged at DEBUG. Moving it after the API
		// chain is what lets the API handler run. It still has to precede the root's own
		// routes: a handler registered after them does not catch what they throw, and
		// the raw error message reaches the client.
		.onError(({ code, error, set }) => {
			if (code === 'NOT_FOUND') {
				set.status = HTTP_STATUS.NOT_FOUND;
				return notFoundError('Resource', RESOURCE_ERROR_CODES.RESOURCE_NOT_FOUND);
			}
			set.status = HTTP_STATUS.INTERNAL_SERVER_ERROR;
			logger.error({ err: error }, 'Root-level unhandled error');
			return internalError(SERVER_ERROR_CODES.SERVER_INTERNAL_ERROR);
		})
		.use(securityTxtRoutes)
		.use(wsRoutes)
		.listen({ hostname: config.server.host, port: config.server.backendPort });

	// Wire up Bun server reference for native WebSocket pub/sub
	if (elysiaApp.server) {
		setBunServer(elysiaApp.server);
	}

	logger.info(
		`${config.app.name} backend running on http://localhost:${config.server.backendPort}`,
	);

	// Initialize scheduled tasks and event loop latency measurement
	registerBuiltInTasks();
	await initializeScheduler();
	measureEventLoopLatency();

	return elysiaApp;
}

/**
 * Start the backend. Every launcher (dev, start, supervisord) runs this file directly, so it calls
 * this with no argument and behaves exactly as before. `configDirOverride` is for throwaway
 * instances only, such as the regression suite's isolated backend, and has the meaning
 * initializeConfig gives it: read config and secrets from that directory, never config/.
 *
 * Resolves with the port the server actually bound, once it is listening; a failed bind exits.
 */
export async function startBackend(configDirOverride?: string): Promise<number | undefined> {
	try {
		app = await createApp(configDirOverride);
	} catch (err) {
		// The log file too: a server without a window has no console that anybody reads. And
		// console.error as fallback, because the logger may not be configured yet.
		logger.fatal({ err }, 'Startup failed');
		logger.flush?.();
		console.error('Startup failed:', err instanceof Error ? err.message : err);
		process.exit(1);
	}
	return app.server?.port;
}

if (import.meta.main) await startBackend();

// Graceful shutdown: stop server, close connections, clean up resources
const SHUTDOWN_TIMEOUT_MS = 15_000;
// Drain budget for in-flight HTTP requests — leaves headroom within the overall
// shutdown timeout for WebSocket/scheduler/database cleanup afterwards.
const SERVER_DRAIN_TIMEOUT_MS = 10_000;
// Kept back from the wait for running tasks, to close the database and flush the log.
const FINAL_CLEANUP_MS = 2_000;

let isShuttingDown = false;

/** Asked twice, for example by `stop` and by the process above, it still runs only once. */
async function handleShutdown(): Promise<void> {
	if (isShuttingDown) return;
	isShuttingDown = true;
	logger.info('Received shutdown signal, starting graceful shutdown...');
	const taskDeadline = performance.now() + SHUTDOWN_TIMEOUT_MS - FINAL_CLEANUP_MS;

	// Hard exit after timeout to prevent hanging
	const forceExit = setTimeout(() => {
		logger.error('Shutdown timed out, forcing exit');
		process.exit(1);
	}, SHUTDOWN_TIMEOUT_MS);
	// Allow process to exit even if the timer is still running
	forceExit.unref();

	try {
		// No task starts from here on; the ones already running go on until step 3.
		stopScheduler();

		// 1. Stop accepting new HTTP connections and drain in-flight requests.
		// Bun's stop() resolves once active requests complete — race against the
		// drain budget so a stuck request can't starve the remaining cleanup.
		if (app.server) {
			await Promise.race([
				Promise.resolve(app.server.stop()),
				Bun.sleep(SERVER_DRAIN_TIMEOUT_MS),
			]);
			logger.info('HTTP server stopped');
		}

		// 2. Close all WebSocket connections
		closeAllConnections();
		logger.info('WebSocket connections closed');

		// 3. Let running tasks record their outcome, while the database is still open
		const unfinished = await waitForRunningTasks(taskDeadline - performance.now());
		if (unfinished.length > 0) {
			logger.warn({ tasks: unfinished }, 'Tasks still running at shutdown were cut off');
		}
		logger.info('Scheduler stopped');

		// 4. Stop rate limit cleanup and event loop latency timer
		stopRateLimitCleanup();
		stopEventLoopLatencyTimer();

		// 5. Close database connections
		closeReadOnlyClient();
		await closeDatabase();

		// 6. Flush logger
		logger.flush();
	} catch (err) {
		logger.error({ error: err }, 'Error during graceful shutdown');
	}

	process.exit(0);
}

process.on('SIGTERM', () => void handleShutdown());
process.on('SIGINT', () => void handleShutdown());

export { app };
