#!/usr/bin/env bun
/**
 * Regression test: the /health OpenAPI description and examples match what the handler returns.
 *
 * The handler in backend/src/create-api-app.ts returns `{ lastChecked, status }`, but the docs said
 * `{ status }`, so the published contract contradicted the code. A derived app found it first
 * (its openapi-response-docs-accuracy audit) and could not keep its fix, because the file is
 * security-infrastructure drift. This extracts the live spec in process (no server) through the
 * extractor the api-types gate uses, with config created from defaults in a disposable directory.
 * 1. The spec extracts, and it has /api/v1/health with a GET. The path is matched exactly, because
 *    a derived app may have routes of its own that end in /health.
 * 2. Both 200 examples, degraded and healthy, hold an ISO `lastChecked` beside a known `status`,
 *    and no other key.
 * 3. The operation's description names `lastChecked`.
 * 4. Negative controls: the stale `{ status }` shape, a non-ISO `lastChecked` and an extra key are
 *    each refused by the same shape rule, and a spec without the exact path has no operation to
 *    check, whatever else ends in /health.
 *
 * Run: bun scripts/test-openapi-health-examples.ts
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { extractOpenAPISpec, type OpenAPISpec } from './lib/api-types/spec-extract.ts';

const HEALTH_PATH = '/api/v1/health';
const HEALTH_STATUSES: readonly string[] = ['healthy', 'degraded', 'unhealthy'];

let failures = 0;
function expect(condition: boolean, message: string): void {
	if (condition) {
		console.log(`  [OK] ${message}`);
		return;
	}
	console.error(`  [FAIL] ${message}`);
	failures++;
}

interface ContentEntry {
	examples?: Record<string, { value?: unknown }>;
}

interface ResponseEntry {
	content?: Record<string, ContentEntry>;
}

type Check = { ok: false; reason: string } | { ok: true };

/** The shape rule for one /health example value, applied to the live spec and to the stale shapes. */
function checkHealthExample(value: unknown): Check {
	if (value === null || typeof value !== 'object') return { ok: false, reason: 'not an object' };
	const example = value as Record<string, unknown>;
	const lastChecked = example['lastChecked'];
	if (typeof lastChecked !== 'string') {
		return { ok: false, reason: 'lastChecked is missing or not a string' };
	}
	if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/.test(lastChecked)) {
		return { ok: false, reason: 'lastChecked is not an ISO timestamp' };
	}
	const status = example['status'];
	if (typeof status !== 'string' || !HEALTH_STATUSES.includes(status)) {
		return { ok: false, reason: `status is not one of ${HEALTH_STATUSES.join(', ')}` };
	}
	const keys = Object.keys(example).sort();
	if (keys.join(',') !== 'lastChecked,status') {
		return { ok: false, reason: `unexpected keys: ${keys.join(', ')}` };
	}
	return { ok: true };
}

/** Elysia flattens the route's detail onto the operation, so the description is a top-level field. */
function operationDescription(operation: Record<string, unknown>): string {
	const description = operation['description'];
	return typeof description === 'string' ? description : '';
}

function healthOperation(paths: OpenAPISpec['paths']): Record<string, unknown> | undefined {
	return paths[HEALTH_PATH]?.['get'] as Record<string, unknown> | undefined;
}

function checkLiveSpec(spec: OpenAPISpec): void {
	const operation = healthOperation(spec.paths);
	expect(operation !== undefined, `${HEALTH_PATH} exposes GET`);
	if (!operation) return;

	const responses = operation['responses'] as Record<string, ResponseEntry> | undefined;
	const examples = responses?.['200']?.content?.['application/json']?.examples;
	expect(examples !== undefined, '/health documents 200 application/json examples');
	for (const name of ['degraded', 'healthy']) {
		const check = checkHealthExample(examples?.[name]?.value);
		const detail = check.ok ? '' : `: ${check.reason}`;
		expect(check.ok, `example "${name}" matches the handler shape${detail}`);
	}
	expect(
		operationDescription(operation).includes('lastChecked'),
		'the /health description documents the lastChecked field',
	);
}

console.log('--- the live /health operation ---');
// A test-owned config directory: the checkout's config/ is never read, created or re-permissioned,
// so the result depends only on the source the cache keys (Roger #87958).
const configDir = mkdtempSync(join(tmpdir(), 'openapi-health-'));
try {
	const extracted = await extractOpenAPISpec(configDir);
	expect(extracted !== null, 'the OpenAPI spec extracts in-process');
	if (extracted) {
		const { [HEALTH_PATH]: health, ...others } = extracted.spec.paths;
		const domain = { '/api/v1/groups/{groupId}/health': { get: { description: 'Domain' } } };
		checkLiveSpec({ ...extracted.spec, paths: { ...domain, ...extracted.spec.paths } });
		expect(
			health !== undefined && healthOperation({ ...others, ...domain }) === undefined,
			`without ${HEALTH_PATH}, no other path ending in /health stands in for it`,
		);
	}
} finally {
	rmSync(configDir, { force: true, recursive: true });
}

console.log('\n--- stale shapes are refused (negative controls) ---');
const stale = checkHealthExample({ status: 'healthy' });
expect(!stale.ok && stale.reason.includes('lastChecked'), 'the stale { status } shape is refused');
const nonIso = checkHealthExample({ lastChecked: 'yesterday', status: 'healthy' });
expect(!nonIso.ok, 'a non-ISO lastChecked is refused');
const extra = checkHealthExample({
	lastChecked: '2026-01-15T09:30:00.000Z',
	status: 'healthy',
	version: 2,
});
expect(!extra.ok, 'an extra key is refused');

if (failures > 0) {
	console.error(`\n[FAIL] ${failures} assertion(s) failed.`);
	process.exit(1);
}
console.log('\n[OK] The /health docs match the handler shape.');
