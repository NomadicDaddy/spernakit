#!/usr/bin/env bun
/**
 * Regression coverage for the Windows ACL helper's child environment
 * (audit-security-1792503686-windows-secret-permission-repair-inherits-the-complete-application-
 * environment).
 *
 * runIcacls launched icacls with no explicit environment, so Bun forwarded the whole parent
 * environment, deployment secrets injected as {SLUG}_* variables included. It now passes
 * buildOsChildEnv() from configSecrets.ts, which copies only the OS variables a system tool needs.
 * It asserts:
 *  1. The builder returns only allowlisted OS variable names, and none of the parent's synthetic
 *     secrets, while PATH (and SystemRoot on Windows) come through when the parent has them.
 *  2. A real child process started with that environment reports, as fixed booleans only, that it
 *     can't see the synthetic secrets and still sees PATH (and SystemRoot on Windows), so a system
 *     executable can start. It never prints its environment.
 *  3. runIcacls in secretPermissions.ts passes env: buildOsChildEnv().
 * test:secret-permissions repairs a disposable fixture through runIcacls itself on this OS.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { platform } from 'node:process';

import { buildOsChildEnv } from '../backend/src/config/configSecrets.ts';

const ROOT = resolve(import.meta.dir, '..');
const ALLOWED = new Set(['PATH', 'PATHEXT', 'SystemRoot', 'TEMP', 'TMP', 'WINDIR']);
const SECRETS: Record<string, string> = {
	ACL_PROBE_UNRELATED_TOKEN: 'acl-probe-unrelated-token-value',
	SPERNAKIT_COOKIE_SECRET: 'acl-probe-cookie-secret-value',
	SPERNAKIT_JWT_PRIVATE_KEY: 'acl-probe-jwt-private-key-value',
};
const failures: string[] = [];
let checks = 0;

function assert(condition: boolean, message: string): void {
	checks += 1;
	if (!condition) failures.push(message);
}

for (const [name, value] of Object.entries(SECRETS)) process.env[name] = value;
const env = buildOsChildEnv();
// Counted, never listed: a failure must not print the parent environment's variable names.
const extra = Object.keys(env).filter((name) => !ALLOWED.has(name)).length;
assert(extra === 0, `only allowlisted OS variables are copied (${String(extra)} others found)`);
assert(
	Object.values(SECRETS).every((value) => !Object.values(env).includes(value)),
	"no synthetic secret is in the child's environment",
);
assert(env['PATH'] !== undefined, 'PATH is copied, so a system executable can be found');
if (platform === 'win32')
	assert(env['SystemRoot'] !== undefined, 'SystemRoot is copied on Windows');

// The child reports fixed presence booleans only, never its environment: if the builder ever
// forwarded everything, a printed environment would carry the seat's real variables (Roger #69221).
const PROBE = [
	'const e = process.env;',
	'const names = JSON.parse(process.argv[1]);',
	'console.log(JSON.stringify({',
	'  path: e.PATH !== undefined || e.Path !== undefined,',
	'  secret: names.some((name) => e[name] !== undefined),',
	'  systemRoot: e.SystemRoot !== undefined,',
	'}));',
].join('\n');
const child = spawnSync(process.execPath, ['-e', PROBE, JSON.stringify(Object.keys(SECRETS))], {
	encoding: 'utf8',
	env,
	windowsHide: true,
});
assert(
	child.status === 0,
	`a child starts with the narrowed environment (exit ${String(child.status)})`,
);
const report = /^\{"path":(true|false),"secret":(true|false),"systemRoot":(true|false)\}$/.exec(
	child.stdout.trim(),
);
assert(report !== null, 'the child answers with the fixed presence report only');
assert(report?.[2] === 'false', 'the child cannot see any synthetic parent secret');
assert(report?.[1] === 'true', 'the child sees PATH');
if (platform === 'win32') assert(report?.[3] === 'true', 'the child sees SystemRoot');

const source = readFileSync(join(ROOT, 'backend/src/config/secretPermissions.ts'), 'utf8');
assert(
	/spawnSync\(ICACLS, args, \{[^}]*env: buildOsChildEnv\(\)/.test(source),
	'runIcacls passes env: buildOsChildEnv() to icacls',
);
assert(
	/const ICACLS = system32Program\('icacls\.exe'\);/.test(source),
	'runIcacls runs icacls by its System32 path, never a bare name',
);

if (failures.length === 0) {
	console.log(`[OK] acl-child-environment: ${String(checks)} assertions.`);
	process.exit(0);
}
console.error('[FAIL] acl-child-environment:');
for (const failure of failures) console.error(' -', failure);
process.exit(1);
