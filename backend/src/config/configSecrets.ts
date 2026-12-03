import { win32 } from 'node:path';

import { configLogger } from './configLogger.ts';

/**
 * Config keys that can be overridden via environment variables for secret injection.
 *
 * This file is the only approved use of process.env FOR CONFIG VALUES in the application.
 * One other read exists — configLogger.ts reads NODE_ENV at module load because the logger
 * must initialize before the schema-validated config is available. No other production source
 * files read process.env.
 *
 * Secrets are injected via environment variables in Docker/production deployments
 * where they must not be stored in config JSON files. The bunfig.toml `env = false`
 * setting prevents automatic .env file loading; these explicit reads are the sole
 * mechanism for environment-based secret overrides.
 *
 * Environment variable names are derived from the app slug:
 *   {SLUG_UPPERCASE}_JWT_PRIVATE_KEY, {SLUG_UPPERCASE}_COOKIE_SECRET, etc.
 */
const SECRET_CONFIG_KEYS: Record<string, string> = {
	applicationApiKey: 'API_KEY',
	backupEncryptionKey: 'BACKUP_ENCRYPTION_KEY',
	backupEncryptionKeyPrevious: 'BACKUP_ENCRYPTION_KEY_PREVIOUS',
	cookieSecret: 'COOKIE_SECRET',
	encryptionKey: 'ENCRYPTION_KEY',
	encryptionKeyPrevious: 'ENCRYPTION_KEY_PREVIOUS',
	jwtPrivateKey: 'JWT_PRIVATE_KEY',
	jwtPrivateKeyPrevious: 'JWT_PRIVATE_KEY_PREVIOUS',
	jwtPublicKey: 'JWT_PUBLIC_KEY',
	jwtPublicKeyPrevious: 'JWT_PUBLIC_KEY_PREVIOUS',
	jwtRefreshPrivateKey: 'JWT_REFRESH_PRIVATE_KEY',
	jwtRefreshPrivateKeyPrevious: 'JWT_REFRESH_PRIVATE_KEY_PREVIOUS',
	jwtRefreshPublicKey: 'JWT_REFRESH_PUBLIC_KEY',
	jwtRefreshPublicKeyPrevious: 'JWT_REFRESH_PUBLIC_KEY_PREVIOUS',
	mfaPrivateKey: 'MFA_PRIVATE_KEY',
	mfaPublicKey: 'MFA_PUBLIC_KEY',
};

/**
 * Nested config paths that can be overridden via environment variables.
 * Each entry maps a dot-separated config path to an env var suffix.
 *
 * Example: 'oauth.github.clientSecret' with slug 'spernakit'
 *   -> env var: SPERNAKIT_OAUTH_GITHUB_CLIENT_SECRET
 */
const NESTED_SECRET_KEYS: Record<string, string> = {
	'alerting.webhook.secret': 'ALERTING_WEBHOOK_SECRET',
	'database.url': 'DATABASE_URL',
	'oauth.github.clientSecret': 'OAUTH_GITHUB_CLIENT_SECRET',
	'oauth.google.clientSecret': 'OAUTH_GOOGLE_CLIENT_SECRET',
	'oauth.microsoft.clientSecret': 'OAUTH_MICROSOFT_CLIENT_SECRET',
	'storage.s3.secretAccessKey': 'STORAGE_S3_SECRET_ACCESS_KEY',
};

/**
 * Every suffix this file combines with the slug prefix to read a secret from the environment.
 * The disposable test fixture deletes exactly these names (scripts/lib/disposable-env.ts), so the
 * list it clears can never drift from the list read here.
 */
const SECRET_ENV_SUFFIXES: readonly string[] = [
	...Object.values(SECRET_CONFIG_KEYS),
	...Object.values(NESTED_SECRET_KEYS),
];

/**
 * Resolve a value from an env var, converting literal \n to real newlines (for PEM keys).
 */
function resolveEnvValue(envValue: string): string {
	return envValue.includes('\\n') ? envValue.replace(/\\n/g, '\n') : envValue;
}

function replaceSecretsWithEnvVars(
	config: Record<string, unknown>,
	slug: string,
): Record<string, unknown> {
	const result = structuredClone(config);
	const prefix = slug.toUpperCase().replace(/-/g, '_');

	// Handle flat security.* keys
	if (result.security && typeof result.security === 'object') {
		const security = result.security as Record<string, string>;

		for (const [configPath, envSuffix] of Object.entries(SECRET_CONFIG_KEYS)) {
			const envVar = `${prefix}_${envSuffix}`;
			const envValue = process.env[envVar];
			if (envValue && typeof security[configPath] === 'string') {
				security[configPath] = resolveEnvValue(envValue);
				configLogger.info(
					{
						configPath: `security.${configPath}`,
						envVar,
						masked: `[${envValue.length} chars]`,
					},
					'Secret loaded from environment variable',
				);
			}
		}
	}

	// Handle nested config paths (oauth, storage, alerting, database)
	for (const [dotPath, envSuffix] of Object.entries(NESTED_SECRET_KEYS)) {
		const envVar = `${prefix}_${envSuffix}`;
		const envValue = process.env[envVar];
		if (!envValue) continue;

		const segments = dotPath.split('.');
		const leafKey = segments.pop();
		if (!leafKey) continue;

		let target: Record<string, unknown> = result;
		let valid = true;

		// Traverse to the parent object
		for (const segment of segments) {
			if (target[segment] && typeof target[segment] === 'object') {
				target = target[segment] as Record<string, unknown>;
			} else {
				valid = false;
				break;
			}
		}

		if (!valid) continue;

		if (typeof target[leafKey] === 'string') {
			target[leafKey] = resolveEnvValue(envValue);
			configLogger.info(
				{
					configPath: dotPath,
					envVar,
					masked: `[${envValue.length} chars]`,
				},
				'Secret loaded from environment variable',
			);
		}
	}

	return result;
}

/**
 * The only parent variables an OS tool child (icacls) receives: what Windows needs to start a
 * system executable and give it a temp folder. The environment can carry injected secrets (the
 * {SLUG}_* variables above), which such a child has no use for, so nothing else is copied. Read
 * here because this file is the approved process.env boundary.
 */
const OS_CHILD_ENV_NAMES = ['PATH', 'PATHEXT', 'SystemRoot', 'TEMP', 'TMP', 'WINDIR'] as const;

/**
 * An explicit environment for an OS tool child: only the variables in OS_CHILD_ENV_NAMES that are
 * set, so application secrets in the parent environment never reach it.
 * @returns The child environment.
 */
function buildOsChildEnv(): Record<string, string> {
	const env: Record<string, string> = {};
	for (const name of OS_CHILD_ENV_NAMES) {
		const value = process.env[name];
		if (value !== undefined) env[name] = value;
	}
	return env;
}

/**
 * The full path of a Windows system program in System32. A bare name such as `icacls` is looked up
 * in the current directory and then PATH, so a planted `icacls.exe` there would run with the
 * app's rights; a System32 path is never searched (Morticia #70375).
 *
 * SystemRoot is used only when it is an absolute Windows path: a blank or relative value would
 * make the result relative and searched again, so it falls back to `C:\Windows` (Roger #70415).
 *
 * @param program - The executable's file name, such as `icacls.exe`
 * @returns `%SystemRoot%\System32\<program>`, always absolute
 */
function system32Program(program: string): string {
	const root = process.env.SystemRoot?.trim() ?? '';
	const base = /^[A-Za-z]:\\/.test(root) && win32.isAbsolute(root) ? root : 'C:\\Windows';
	return win32.join(base, 'System32', program);
}

export { buildOsChildEnv, replaceSecretsWithEnvVars, SECRET_ENV_SUFFIXES, system32Program };
