import type { ErrorCode } from 'spernakit-shared';

class UniqueConstraintError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'UniqueConstraintError';
	}
}

function isUniqueConstraintError(error: unknown): error is UniqueConstraintError {
	return error instanceof UniqueConstraintError;
}

function getRawErrorField(error: unknown, field: 'code' | 'constraint'): string | undefined {
	if (typeof error !== 'object' || error === null || !(field in error)) return undefined;

	const value = (error as Record<typeof field, unknown>)[field];
	return typeof value === 'string' ? value : undefined;
}

function isRawUniqueViolation(error: unknown, target?: string): boolean {
	const message = error instanceof Error ? error.message : '';
	const code = getRawErrorField(error, 'code');
	const constraint = getRawErrorField(error, 'constraint');

	if (message.includes('UNIQUE constraint failed:')) {
		return target ? message.includes(`UNIQUE constraint failed: ${target}`) : true;
	}

	const isPostgresUnique =
		code === '23505' || message.includes('duplicate key value violates unique constraint');

	if (!isPostgresUnique) return false;
	if (!target) return true;

	return Boolean(constraint?.includes(target) || message.includes(target));
}

class NotFoundError extends Error {
	constructor(resource: string) {
		super(`${resource} not found`);
		this.name = 'NotFoundError';
	}
}

class MfaAlreadyEnabledError extends Error {
	constructor(message = 'MFA is already enabled. Disable it first to re-configure.') {
		super(message);
		this.name = 'MfaAlreadyEnabledError';
	}
}

function isMfaAlreadyEnabledError(error: unknown): error is MfaAlreadyEnabledError {
	return error instanceof MfaAlreadyEnabledError;
}

/** A delete refused because other records still depend on the resource; answered as HTTP 409. */
class ResourceProtectedError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'ResourceProtectedError';
	}
}

function isResourceProtectedError(error: unknown): error is ResourceProtectedError {
	return error instanceof ResourceProtectedError;
}

/**
 * An OAuth sign-in refused on purpose (registration switched off, or an email that already has
 * an account), as opposed to a provider or network failure. It carries the error code the
 * callback logs; the public response stays the generic OAuth failure.
 */
class OAuthRefusalError extends Error {
	readonly code: ErrorCode;

	constructor(code: ErrorCode, message: string) {
		super(message);
		this.name = 'OAuthRefusalError';
		this.code = code;
	}
}

function isOAuthRefusalError(error: unknown): error is OAuthRefusalError {
	return error instanceof OAuthRefusalError;
}

function extractErrorMessage(err: unknown, fallback: string): string {
	return err instanceof Error ? err.message : fallback;
}

export {
	extractErrorMessage,
	isMfaAlreadyEnabledError,
	isOAuthRefusalError,
	isRawUniqueViolation,
	isResourceProtectedError,
	isUniqueConstraintError,
	MfaAlreadyEnabledError,
	NotFoundError,
	OAuthRefusalError,
	ResourceProtectedError,
	UniqueConstraintError,
};
