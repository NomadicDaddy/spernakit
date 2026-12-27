import { and, eq, lte } from 'drizzle-orm';
import { createHash, randomBytes } from 'node:crypto';

import type { ApiKeyScope } from '../../types/apiKeys.ts';

import { getDb } from '../../db/index.ts';
import { apiKeys } from '../../db/schema/apiKeys.ts';
import { encrypt } from '../../utils/encryption.ts';

/** API key data for display and general operations: no hash and no secret. */
interface ApiKeyInfo {
	createdAt: Date;
	createdBy: number;
	expiresAt: Date | null;
	id: number;
	isActive: boolean;
	keyName: string;
	keyScope: ApiKeyScope;
	lastUsedAt: Date | null;
}

/** Extended API key data that includes the hash and encrypted secret for validation operations. */
interface ApiKeyValidationData extends ApiKeyInfo {
	keyHash: string;
	keySecret: null | string;
}

type DbTransaction = Parameters<Parameters<ReturnType<typeof getDb>['transaction']>[0]>[0];

interface CreateApiKeyInput {
	createdBy: number;
	expiresAt?: Date | null;
	keyName: string;
	keyScope: ApiKeyScope;
}

/**
 * Generate a random API key (32 bytes hex-encoded).
 *
 * @returns Random API key string
 */
function generateApiKeyString(): string {
	return randomBytes(32).toString('hex');
}

/**
 * Hash an API key using Bun.password (bcrypt algorithm).
 *
 * @param apiKey - Plain API key to hash
 * @returns Bcrypt hash string
 */
async function hashApiKey(apiKey: string): Promise<string> {
	return Bun.password.hash(apiKey, { algorithm: 'bcrypt', cost: 12 });
}

/**
 * Generate SHA-256 hash for fast index lookup (timing-safe).
 * This hash is used for O(1) database lookup to prevent timing attacks.
 *
 * @param apiKey - Plain API key to hash
 * @returns Hex-encoded SHA-256 hash
 */
function generateKeyIndexHash(apiKey: string): string {
	return createHash('sha256').update(apiKey).digest('hex');
}

/**
 * Verify an API key against a bcrypt hash using timing-safe comparison.
 *
 * @param apiKey - Plain API key to verify
 * @param hash - Bcrypt hash to compare against
 * @returns True if the API key matches the hash
 */
async function verifyApiKey(apiKey: string, hash: string): Promise<boolean> {
	return Bun.password.verify(apiKey, hash);
}

/**
 * Revoke the user's expired key of this name, if there is one. It still counts as active in the
 * unique index on names, which would refuse the new key.
 * @param tx
 * @param userId
 * @param keyName
 * @param now
 */
function releaseExpiredName(tx: DbTransaction, userId: number, keyName: string, now: Date): void {
	tx.update(apiKeys)
		.set({ isActive: false, updatedAt: now })
		.where(
			and(
				eq(apiKeys.createdBy, userId),
				eq(apiKeys.keyName, keyName),
				eq(apiKeys.isActive, true),
				lte(apiKeys.expiresAt, now),
			),
		)
		.run();
}

/**
 * Generate a new API key for a user. An expired key of the same name is revoked with it.
 *
 * @param input - API key creation parameters
 * @returns Object containing plain API key (only shown once) and stored key data
 */
async function generateApiKey(input: CreateApiKeyInput): Promise<{
	apiKey: string;
	apiKeySecret: string;
	keyData: ApiKeyInfo;
}> {
	const db = getDb();
	const plainApiKey = generateApiKeyString();
	const keySecret = generateApiKeyString();
	const keyIndexHash = generateKeyIndexHash(plainApiKey);
	const [keyHash, encryptedSecret] = await Promise.all([
		hashApiKey(plainApiKey),
		encrypt(keySecret),
	]);
	const now = new Date();

	const keyData = db.transaction((tx) => {
		releaseExpiredName(tx, input.createdBy, input.keyName, now);
		return tx
			.insert(apiKeys)
			.values({
				createdAt: now,
				createdBy: input.createdBy,
				expiresAt: input.expiresAt ?? null,
				isActive: true,
				keyHash,
				keyIndexHash,
				keyName: input.keyName,
				keyScope: input.keyScope,
				keySecret: encryptedSecret,
				updatedAt: now,
			})
			.returning({
				createdAt: apiKeys.createdAt,
				createdBy: apiKeys.createdBy,
				expiresAt: apiKeys.expiresAt,
				id: apiKeys.id,
				isActive: apiKeys.isActive,
				keyName: apiKeys.keyName,
				keyScope: apiKeys.keyScope,
				lastUsedAt: apiKeys.lastUsedAt,
			})
			.get();
	});

	return {
		apiKey: plainApiKey,
		apiKeySecret: keySecret,
		keyData: keyData as ApiKeyInfo,
	};
}

export { generateApiKey, generateKeyIndexHash, verifyApiKey };
export type { ApiKeyInfo, ApiKeyValidationData, CreateApiKeyInput };
