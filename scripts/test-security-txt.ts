#!/usr/bin/env bun
/**
 * Gate: security.txt names a contact that reaches somebody, and an app without one serves no file
 * (remediation-20261126-security-txt-unroutable-contact).
 *
 * Starts the real backend twice on throwaway databases and reads /.well-known/security.txt without
 * signing in. It asserts:
 *  1. With a contact: that contact, an Expires between 179 and 181 days ahead, the language and the
 *     content type. Without one: 404.
 *  2. Config validation refuses an address under .local and a value without a usable scheme.
 *  3. Setup leaves a new app without a contact, and one that the app chose stays.
 *  4. nginx passes the path on; its rule against paths that start with a dot refused it.
 *
 * Run: bun scripts/test-security-txt.ts
 */
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chdir, exit } from 'node:process';

import { loadDefaults } from '../backend/src/config/configUtils.ts';
import { validateMergedInstance } from './lib/config-validation.ts';
import { startBackend, stopBackend } from './lib/regression/backend.ts';
import { createRun, removeRun, type Run } from './lib/regression/instance.ts';
import { createJsonConfig } from './lib/setup/config-writer.ts';
import { TEMPLATE_SECURITY_CONTACT } from './lib/template/types.ts';

const repoRoot = resolve(import.meta.dir, '..');
const CONTACT = 'mailto:security@example.com';
const DAY = 86_400_000;
const failures: string[] = [];
function assert(condition: boolean, message: string): void {
	if (!condition) failures.push(message);
}

/** Start the backend with this contact and read the file from it. */
async function serve(
	run: Run,
	securityContact: string,
	name: string,
): Promise<{ body: string; response: Response }> {
	const backend = await startBackend(
		{ ...run, app: { securityContact }, configDir: join(run.configDir, name) },
		'http://127.0.0.1:1',
		`${name}.db`,
	);
	try {
		const response = await fetch(`${backend.origin}/.well-known/security.txt`);
		return { body: await response.text(), response };
	} finally {
		await stopBackend(backend);
	}
}

async function servedCases(): Promise<void> {
	const run = createRun();
	try {
		for (const name of ['with', 'without']) mkdirSync(join(run.configDir, name));
		const [named, empty] = await Promise.all([
			serve(run, CONTACT, 'with'),
			serve(run, '', 'without'),
		]);
		const lines = named.body.split('\n');
		assert(named.response.status === 200, `1: must answer 200, got ${named.response.status}`);
		assert(
			lines.includes(`Contact: ${CONTACT}`),
			`1: must name the contact, got ${named.body}`,
		);
		assert(lines.includes('Preferred-Languages: en'), '1: must name the language');
		const type = named.response.headers.get('content-type');
		assert(type === 'text/plain; charset=utf-8', `1: content type, got ${String(type)}`);
		const expires = lines.find((line) => line.startsWith('Expires: '))?.slice(9) ?? '';
		const days = (Date.parse(expires) - Date.now()) / DAY;
		assert(days > 179 && days < 181, `1: must expire in about 180 days, got "${expires}"`);
		assert(/^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(expires), `1: RFC 3339 date, got "${expires}"`);
		assert(empty.response.status === 404, `1: no contact, got ${empty.response.status}`);
		assert(!empty.body.includes('Contact'), '1: no contact, no contact line');
	} finally {
		for (const path of removeRun(run)) console.warn(`[WARN] left behind: ${path}`);
	}
}

function refuses(securityContact: string): boolean {
	const defaults = loadDefaults() as Record<string, unknown>;
	const app = { ...(defaults['app'] as object), securityContact };
	const { schemaIssues, securityIssues } = validateMergedInstance(defaults, { app }, 'unused');
	assert(schemaIssues.length === 0, `2: ${securityContact} must reach the check of its value`);
	return securityIssues.some(
		(issue) => issue.field === 'app.securityContact' && issue.level === 'error',
	);
}

function validationCases(): void {
	const good = ['', CONTACT, `${CONTACT}?subject=Report`, 'https://example.com/report'];
	for (const contact of good) assert(!refuses(contact), `2: "${contact}" must be accepted`);
	const bad = [
		'mailto:security@myapp.local',
		'mailto:security@myapp.LOCAL?subject=Report',
		'security@example.com',
		'http://example.com/report',
		'mailto:',
		`${CONTACT}\nExpires: 2099-01-01T00:00:00Z`,
	];
	for (const contact of bad) assert(refuses(contact), `2: "${contact}" must be refused`);
}

const FILES = ['backend/src/config/defaults.json', 'config/example.json', 'config/new-app.json'];

const SETTINGS = {
	appDescription: 'New',
	appName: 'New App',
	appSlug: 'new-app',
	appVersion: '0.1.0',
	backendPort: '4001',
	frontendPort: '4000',
};
const PAIR = { privateKey: 'unused', publicKey: 'unused' };
const KEYS = {
	appApiKey: 'unused',
	backupEncryptionKey: 'unused',
	cookieSecret: 'unused',
	encryptionKey: 'unused',
	jwtKeyPair: PAIR,
	jwtRefreshKeyPair: PAIR,
	mfaKeyPair: PAIR,
};

/** Run setup's config step on copies of the tracked files, and read what each names afterward. */
function setUp(before: string): string[] {
	const dir = mkdtempSync(join(tmpdir(), 'spernakit-security-txt-'));
	try {
		for (const file of FILES.slice(0, 2)) {
			cpSync(join(repoRoot, file), join(dir, file), { recursive: true });
			const config = JSON.parse(readFileSync(join(dir, file), 'utf8')) as { app: object };
			Object.assign(config.app, { securityContact: before });
			writeFileSync(join(dir, file), JSON.stringify(config));
		}
		chdir(dir);
		createJsonConfig(SETTINGS, KEYS);
		return FILES.map((file) => {
			const config = JSON.parse(readFileSync(join(dir, file), 'utf8')) as {
				app: { securityContact?: string };
			};
			return String(config.app.securityContact);
		});
	} finally {
		chdir(repoRoot);
		rmSync(dir, { force: true, recursive: true });
	}
}

function setupCases(): void {
	const fresh = setUp(TEMPLATE_SECURITY_CONTACT);
	assert(fresh.join() === ',,', `3: a new app must have no contact, got ${fresh.join()}`);
	const chosen = setUp(CONTACT);
	assert(
		chosen.every((contact) => contact === CONTACT),
		`3: the app's own contact must stay, got ${chosen.join()}`,
	);
	const { app } = loadDefaults() as { app: { securityContact?: string; slug: string } };
	if (app.slug === 'spernakit') {
		assert(app.securityContact === TEMPLATE_SECURITY_CONTACT, "3: the template's own contact");
	}
}

function nginxCases(): void {
	const config = readFileSync(join(repoRoot, 'docker', 'nginx.conf'), 'utf8');
	const block = /location = \/\.well-known\/security\.txt \{([^}]*)\}/.exec(config)?.[1] ?? '';
	assert(block.includes('proxy_pass http://backend;'), '4: nginx must pass security.txt on');
}

validationCases();
setupCases();
nginxCases();
await servedCases();

if (failures.length > 0) {
	console.error('[FAIL] security.txt:');
	for (const failure of failures) console.error(`  - ${failure}`);
	exit(1);
}
console.log('[OK] security.txt names a contact that reaches somebody, or is not there.');
exit(0);
