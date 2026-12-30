#!/usr/bin/env bun
/**
 * Gate: an email address is stored and matched without regard to letter case
 * (audit-logic-1790885878-email-addresses-are-stored-as-typed-but-matched-case-sensitively-at-login-and-pa).
 *
 * The defect: registering as Alice@Example.com stored that spelling, so signing in or asking for a
 * reset as alice@example.com found no account, and the lowercase form could register a second one.
 *
 *  1. Through the real routes: an account registered in mixed case is stored in lowercase, signs in
 *     and gets a reset link with either form, and no second account takes the other form. An
 *     administrator's edit that changes only letter case keeps the verification, the reset link and
 *     the sessions; an edit to another address, the control, ends all three.
 *  2. An OAuth sign-in in mixed case finds the existing account and is refused as a collision.
 *  3. The migration lowercases and trims stored addresses, deleted accounts included. When two
 *     accounts would then share one it fails, changes nothing and is not recorded as applied.
 *  4. The seed stores its addresses in lowercase and finds its crawl account in any letter case.
 *
 * Run: bun scripts/test-email-normalization.ts
 */
import { Database } from 'bun:sqlite';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { exit } from 'node:process';

import { initializeConfig } from '../backend/src/config/configLoader.ts';
import { runAutoMigrations } from '../backend/src/db/autoMigrate.ts';
import { eq, getDb } from '../backend/src/db/index.ts';
import { settings } from '../backend/src/db/schema/settings.ts';
import { users } from '../backend/src/db/schema/users.ts';
import { executeSeedOrchestration } from '../backend/src/db/seed/orchestration.ts';
import { generateAndStoreCsrfToken } from '../backend/src/plugins/csrf.ts';
import { updateAuthSettings } from '../backend/src/services/auth/authSecurityService.ts';
import { requestPasswordReset } from '../backend/src/services/authService.ts';
import { linkAccountOrCreateUser } from '../backend/src/services/oauth/oauthAccountService.ts';
import { isOAuthRefusalError } from '../backend/src/utils/errorTypes.ts';
import { type App, type Claim, post, put, startFixture } from './lib/auth-ordering-fixture.ts';
import { seedUserId, startTempDatabase } from './lib/temp-db-app.ts';

const repoRoot = resolve(import.meta.dir, '..');
const MIGRATIONS = join(repoRoot, 'backend', 'drizzle');
const MIGRATION_NAME = '_lowercase_user_emails';
const PASSWORD = 'Mixed-Case-1!';
const TYPED = 'Alice@Example.com';
const STORED = 'alice@example.com';

const failures: string[] = [];
function assert(condition: boolean, message: string): void {
	if (!condition) failures.push(message);
}

type UserRow = typeof users.$inferSelect;

function byName(username: string): undefined | UserRow {
	return getDb().select().from(users).where(eq(users.username, username)).get();
}

async function register(app: App, email: string, username: string): Promise<void> {
	const body = { confirmPassword: PASSWORD, email, password: PASSWORD, username };
	const response = await post(app, '/api/v1/auth/register', body);
	// The route answers a taken address the same way, so the rows say what happened.
	assert(response.status === 201, `1: registering must answer 201, got ${response.status}`);
}

async function accountCases(app: App): Promise<void> {
	updateAuthSettings({ selfRegistrationEnabled: true }, seedUserId('SYSOP'));
	await register(app, TYPED, 'alice');
	assert(byName('alice')?.email === STORED, `1: must store ${STORED}`);

	for (const username of [STORED, TYPED, ` ${STORED}`, 'alice']) {
		const response = await post(app, '/api/v1/auth/login', { password: PASSWORD, username });
		assert(
			response.status === 200,
			`1: signing in as "${username}" must work, got ${response.status}`,
		);
	}

	getDb().update(users).set({ emailVerified: true }).where(eq(users.username, 'alice')).run();
	for (const email of [STORED, TYPED]) {
		assert(requestPasswordReset(email) !== null, `1: ${email} must get a reset link`);
	}

	for (const [email, username] of [
		[STORED, 'alicelower'],
		['ALICE@EXAMPLE.COM', 'aliceupper'],
	] as const) {
		await register(app, email, username);
		assert(byName(username) === undefined, `1: ${email} must not open a second account`);
	}
}

/** Edit Alice's email as an administrator and return the row afterward. */
async function edit(app: App, email: string): Promise<undefined | UserRow> {
	const admin: Claim = { id: seedUserId('ADMIN'), role: 'ADMIN' };
	const id = byName('alice')?.id;
	const csrf = await generateAndStoreCsrfToken(admin.id);
	const response = await put(app, `/api/v1/users/${String(id)}`, { email }, admin, csrf);
	assert(
		response.status === 200,
		`1: editing to ${email} must answer 200, got ${response.status}`,
	);
	return byName('alice');
}

async function adminEditCases(app: App): Promise<void> {
	getDb()
		.update(users)
		.set({ csrfToken: 'session', emailVerified: true, resetToken: 'reset' })
		.where(eq(users.username, 'alice'))
		.run();
	const sameAddress = await edit(app, TYPED);
	assert(sameAddress?.email === STORED, '1: an edit must store the lowercase form');
	assert(sameAddress?.emailVerified === true, '1: letter case alone must keep the verification');
	assert(sameAddress?.resetToken === 'reset', '1: letter case alone must keep the reset link');
	assert(sameAddress?.csrfToken === 'session', '1: letter case alone must keep the sessions');

	const otherAddress = await edit(app, 'Alice@Elsewhere.example');
	assert(
		otherAddress?.email === 'alice@elsewhere.example',
		'1: control: the address must change',
	);
	assert(
		otherAddress?.emailVerified === false &&
			otherAddress.resetToken === null &&
			otherAddress.csrfToken === null,
		'1: control: another address must end the verification, the reset link and the sessions',
	);
}

async function oauthCase(): Promise<void> {
	const before = getDb().select().from(users).all().length;
	let refused = false;
	try {
		await linkAccountOrCreateUser(
			'google',
			{ accessToken: 'a' },
			{
				email: 'ALICE@Elsewhere.example',
				emailVerified: true,
				name: 'alice-again',
				providerAccountId: 'g-alice',
			},
		);
	} catch (err) {
		refused = isOAuthRefusalError(err) && err.message.includes('already exists');
	}
	assert(refused, '2: an OAuth address that differs in letter case must collide');
	assert(getDb().select().from(users).all().length === before, '2: nothing must be written');
}

/**
 * The migrations folder as it was just before or just after the one under test, in a folder of its
 * own. An app adds migrations of its own later, and those have no part in this test.
 */
function migrationsAsOf(when: 'after' | 'before', dir: string): string {
	const journal = JSON.parse(readFileSync(join(MIGRATIONS, 'meta', '_journal.json'), 'utf8')) as {
		entries: { tag: string }[];
	};
	const at = journal.entries.findIndex((entry) => entry.tag.endsWith(MIGRATION_NAME));
	assert(at > 0, `3: the journal must list ${MIGRATION_NAME}`);
	journal.entries = journal.entries.slice(0, when === 'after' ? at + 1 : at);

	const folder = join(dir, when);
	const kept = new Set(journal.entries.map((entry) => `${entry.tag}.sql`));
	cpSync(MIGRATIONS, folder, {
		filter: (path) => !path.endsWith('.sql') || kept.has(basename(path)),
		recursive: true,
	});
	writeFileSync(join(folder, 'meta', '_journal.json'), JSON.stringify(journal));
	return folder;
}

/** Migrate a database holding these addresses; the last account is a deleted one. */
function migrate(emails: string[]): { after: string[]; applied: number; error: string } {
	const dir = mkdtempSync(join(tmpdir(), 'spernakit-email-migration-'));
	try {
		const dbPath = join(dir, 'test.db');
		runAutoMigrations(dbPath, migrationsAsOf('before', dir));
		const before = new Database(dbPath);
		const insert = before.query(
			`INSERT INTO users (username, email, password_hash, role, is_deleted, created_at, updated_at)
			 VALUES (?, ?, 'unused', 'VIEWER', ?, 0, 0)`,
		);
		emails.forEach((email, at) =>
			insert.run(`user${String(at)}`, email, at === emails.length - 1 ? 1 : 0),
		);
		const applied = (db: Database): number =>
			db.query<{ n: number }, []>('SELECT count(*) AS n FROM __drizzle_migrations').get()
				?.n ?? 0;
		const appliedBefore = applied(before);
		insert.finalize();
		before.close();

		let error = '';
		try {
			runAutoMigrations(dbPath, migrationsAsOf('after', dir));
		} catch (err) {
			error = err instanceof Error ? err.message : String(err);
		}
		const db = new Database(dbPath, { readonly: true });
		const after = db.query<{ email: string }, []>('SELECT email FROM users ORDER BY id').all();
		const result = {
			after: after.map((row) => row.email),
			applied: applied(db) - appliedBefore,
			error,
		};
		db.close();
		return result;
	} finally {
		rmSync(dir, { force: true, recursive: true });
	}
}

function migrationCases(): void {
	const clean = migrate(['Bob@Example.com', 'carol@example.com', ' Dan@Example.com ']);
	assert(clean.error === '', `3: distinct addresses must migrate, got "${clean.error}"`);
	assert(
		clean.after.join() === 'bob@example.com,carol@example.com,dan@example.com',
		`3: every address must be lowercase and trimmed, got ${clean.after.join()}`,
	);
	assert(clean.applied >= 1, '3: the migration must be recorded');

	// The colliding pair comes second, so a run that kept its first change would show it.
	const pair = ['Bob@Example.com', 'erin@example.com', 'Erin@Example.com'];
	const refused = migrate(pair);
	assert(
		refused.error.includes('users.email'),
		`3: two accounts with one address must stop the migration, got "${refused.error}"`,
	);
	assert(
		refused.after.join() === pair.join(),
		`3: a refused migration must change no address, got ${refused.after.join()}`,
	);
	assert(refused.applied === 0, '3: a refused migration must not be recorded');
}

async function seedCase(): Promise<void> {
	const world = startTempDatabase(repoRoot, 'spernakit-email-seed-');
	try {
		// Only with this on does the seed clear the crawl account's flag, which shows it was found.
		// Written directly, because the service needs an account to name as the author.
		getDb()
			.insert(settings)
			.values({
				key: 'authentication',
				value: JSON.stringify({ requirePasswordChange: true }),
			})
			.run();
		executeSeedOrchestration(getDb(), {
			bcryptRounds: 4,
			crawlEmail: 'SYSOP@Example.com',
			isProduction: false,
			seedUsers: [
				{
					email: 'Sysop@Example.com',
					password: PASSWORD,
					role: 'SYSOP',
					username: 'sysop',
				},
			],
		});
		const row = byName('sysop');
		assert(row?.email === 'sysop@example.com', '4: the seed must store lowercase');
		assert(row?.requiresPasswordChange === false, '4: the crawl account must be found');
	} finally {
		await world.dispose();
	}
}

// First, because the authentication settings it writes must not be cached yet.
initializeConfig();
await seedCase();

const fixture = await startFixture(repoRoot, { disposable: true });
try {
	await accountCases(fixture.app);
	await adminEditCases(fixture.app);
	await oauthCase();
	// Let the last request's after-response work finish while its database is open.
	await Bun.sleep(0);
} finally {
	await fixture.dispose();
}
migrationCases();

if (failures.length > 0) {
	console.error('[FAIL] email normalization:');
	for (const failure of failures) console.error(`  - ${failure}`);
	exit(1);
}
console.log('[OK] email addresses are stored and matched without regard to letter case.');
