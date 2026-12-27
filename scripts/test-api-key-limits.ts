#!/usr/bin/env bun
/**
 * Gate: an API key that no longer works takes no place, holds no name and hides no working key, and
 * the scopes the create dialog offers are the ones the server accepts
 * (remediation-20261205-api-key-tab-quota-list-and-scope-choices-disagree-with-the-server).
 *
 * Runs the real API on a throwaway database. It asserts:
 *  1. Ten expired keys, the whole limit, don't stop a new one. Ten that work do.
 *  2. An expired key's name can be used again, which revokes the expired key. A working key's can't.
 *  3. The list shows working keys, then expired ones, then revoked ones, each newest first. An
 *     eleventh key is there and first, and of the ended keys the newest 100 are, with hasMore.
 *  4. For every role, apiKeyScopesForRole names exactly the scopes the create route accepts.
 *
 * Run: bun scripts/test-api-key-limits.ts
 */
import { resolve } from 'node:path';
import { exit } from 'node:process';

import { eq, getDb } from '../backend/src/db/index.ts';
import { apiKeys } from '../backend/src/db/schema/apiKeys.ts';
import { generateAndStoreCsrfToken } from '../backend/src/plugins/csrf.ts';
import { API_KEY_SCOPES, apiKeyScopesForRole } from '../shared/src/apiKeyScopes.ts';
import { ROLES, type UserRole } from '../shared/src/roles.ts';
import { type App, type Claim, get, post, startFixture } from './lib/auth-ordering-fixture.ts';
import { seedUserId } from './lib/temp-db-app.ts';

const LIMIT = 10;
const DAY = 86_400_000;
const failures: string[] = [];
function assert(condition: boolean, message: string): void {
	if (!condition) failures.push(message);
}

type State = 'expired' | 'revoked' | 'working';
let stored = 0;

/** Store a key directly, `age` days old; hashing one per row would only cost time. */
function store(owner: Claim, keyName: string, state: State, age: number): void {
	stored += 1;
	const createdAt = new Date(Date.now() - age * DAY);
	getDb()
		.insert(apiKeys)
		.values({
			createdAt,
			createdBy: owner.id,
			expiresAt: state === 'expired' ? new Date(Date.now() - 60_000) : null,
			isActive: state !== 'revoked',
			keyHash: 'not-used',
			keyIndexHash: `index-${String(stored)}`,
			keyName,
			updatedAt: createdAt,
		})
		.run();
}

function clear(owner: Claim): void {
	getDb().delete(apiKeys).where(eq(apiKeys.createdBy, owner.id)).run();
}

const pathOf = (owner: Claim): string => `/api/v1/users/${String(owner.id)}/api-keys`;

async function create(app: App, owner: Claim, keyName: string, scope = 'read'): Promise<number> {
	const csrf = await generateAndStoreCsrfToken(owner.id);
	return (await post(app, pathOf(owner), { keyName, scope }, owner, csrf)).status;
}

async function list(app: App, owner: Claim): Promise<{ hasMore?: boolean; names: string[] }> {
	const body = (await (await get(app, pathOf(owner), owner)).json()) as {
		data: { keyName: string }[];
		hasMore?: boolean;
	};
	return { ...body, names: body.data.map((key) => key.keyName) };
}

async function limitCases(app: App, owner: Claim): Promise<void> {
	for (let at = 0; at < LIMIT; at += 1) store(owner, `old-${String(at)}`, 'expired', 40 + at);
	const beside = await create(app, owner, 'fresh');
	assert(beside === 201, `1: a key beside ten expired ones must answer 201, got ${beside}`);
	const { names } = await list(app, owner);
	assert(names[0] === 'fresh', `3: the eleventh key must be first, got ${names[0] ?? 'none'}`);
	assert(names.length === LIMIT + 1, `3: all eleven keys must be listed, got ${names.length}`);

	const again = await create(app, owner, 'old-3');
	assert(again === 201, `2: an expired key's name must answer 201, got ${again}`);
	const rows = getDb().select().from(apiKeys).where(eq(apiKeys.keyName, 'old-3')).all();
	assert(
		rows.map((row) => row.isActive).join() === 'false,true',
		`2: the expired key must be revoked, got ${rows.map((row) => row.isActive).join()}`,
	);
	const taken = await create(app, owner, 'old-3');
	assert(taken === 409, `2: a working key's name must answer 409, got ${taken}`);

	clear(owner);
	for (let at = 0; at < LIMIT; at += 1) store(owner, `held-${String(at)}`, 'working', at);
	const over = await create(app, owner, 'one-too-many');
	assert(over === 409, `1: a key beside ten working ones must answer 409, got ${over}`);
}

async function listCases(app: App, owner: Claim): Promise<void> {
	clear(owner);
	store(owner, 'revoked-new', 'revoked', 1);
	store(owner, 'expired-old', 'expired', 9);
	store(owner, 'working-old', 'working', 300);
	store(owner, 'revoked-old', 'revoked', 8);
	store(owner, 'expired-new', 'expired', 2);
	store(owner, 'working-new', 'working', 5);
	const ordered = await list(app, owner);
	assert(
		ordered.names.join() ===
			'working-new,working-old,expired-new,expired-old,revoked-new,revoked-old',
		`3: working, expired, revoked, each newest first, got ${ordered.names.join()}`,
	);
	assert(ordered.hasMore === false, '3: a complete list must say so');

	for (let at = 0; at < 97; at += 1) store(owner, `gone-${String(at)}`, 'revoked', 10 + at);
	const cut = await list(app, owner);
	assert(cut.hasMore === true, '3: a list that leaves keys out must say so');
	assert(cut.names.length === 102, `3: two working and 100 ended keys, got ${cut.names.length}`);
	assert(cut.names.includes('working-old'), '3: a working key must never be left out');
	assert(!cut.names.includes('gone-96'), '3: the oldest ended key must be the one left out');
}

async function scopeCases(app: App): Promise<void> {
	const offered: Partial<Record<UserRole, string>> = {};
	for (const role of ROLES) {
		const owner: Claim = { id: seedUserId(role), role };
		clear(owner);
		const accepted: string[] = [];
		for (const scope of [API_KEY_SCOPES.READ, API_KEY_SCOPES.WRITE, API_KEY_SCOPES.ADMIN]) {
			if ((await create(app, owner, scope, scope)) === 201) accepted.push(scope);
		}
		offered[role] = apiKeyScopesForRole(role).join();
		assert(
			offered[role] === accepted.join(),
			`4: ${role} is offered ${offered[role]}, but the server accepts ${accepted.join()}`,
		);
	}
	assert(offered.VIEWER === 'read', `4: a VIEWER must be offered read, got ${offered.VIEWER}`);
	assert(offered.OPERATOR === 'read,write', `4: an OPERATOR, got ${offered.OPERATOR}`);
	assert(offered.ADMIN === 'read,write,admin', `4: an ADMIN, got ${offered.ADMIN}`);
}

const { app, dispose } = await startFixture(resolve(import.meta.dir, '..'), { disposable: true });
try {
	const owner: Claim = { id: seedUserId('OPERATOR'), role: 'OPERATOR' };
	await limitCases(app, owner);
	await listCases(app, owner);
	await scopeCases(app);
	// Let the last request's after-response work finish while its database is open.
	await Bun.sleep(0);
} finally {
	await dispose();
}

if (failures.length > 0) {
	console.error('[FAIL] API key limits:');
	for (const failure of failures) console.error(`  - ${failure}`);
	exit(1);
}
console.log('[OK] ended API keys take no place, and the offered scopes are the accepted ones.');
