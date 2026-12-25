/**
 * The backend port for deploy:local-prod. The backend listens on the port in its config, and nginx
 * is sent to the one in compose.vars, so the two have to be the same. A config that is kept decides.
 */

/** The fields of an operator's kept config that the deployer reads. */
export interface KeptConfig {
	security?: { cookieSecure?: unknown };
	server?: { backendPort?: unknown };
}

interface PortSources {
	configPath: string;
	defaultPort: unknown;
	/** Null when there is no config to keep, or it can't be read. */
	keptConfig: KeptConfig | null;
	/** The `--backend-port` flag, if it was given. */
	requested: string | undefined;
}

/** Whether a value is in the range the backend's own config schema accepts. */
export function isPort(value: unknown): value is number {
	return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 65535;
}

/**
 * Settle the port that compose.vars and the config both get.
 *
 * @param sources - The flag, the config that is kept and the default.
 * @returns The port, or a one-line refusal.
 */
export function settleBackendPort(sources: PortSources): number | string {
	const { configPath, defaultPort, keptConfig } = sources;
	const requested = sources.requested === undefined ? null : Number(sources.requested);
	if (requested !== null && !isPort(requested)) {
		return '--backend-port must be a whole number from 1 to 65535';
	}
	const configured = keptConfig?.server?.backendPort ?? defaultPort;
	const port = keptConfig ? configured : (requested ?? configured);
	if (!isPort(port)) return `server.backendPort in ${configPath} is not a port from 1 to 65535`;
	if (requested !== null && requested !== port) {
		return (
			`--backend-port ${requested} differs from server.backendPort=${port} in ${configPath}, ` +
			`which is kept. Leave the flag out, or change the config first.`
		);
	}
	return port;
}
