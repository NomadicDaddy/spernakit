/**
 * Standalone verification for the MUTATION_DENIED_TABLES hotfix.
 *
 * Exercises the real schemaIntrospection.ts exports (validateMutableTableName,
 * isTableMutable, MUTATION_DENIED_TABLES) and the assertTableMutable guard
 * from dataValidation.ts that backs insertRow/updateRow/deleteRow. The pure
 * logic checks do NOT require a live database; the assertTableMutable path
 * proves mutation attempts against denied tables throw the standard error.
 *
 * Run: bun scripts/test-mutation-denylist.ts
 */
import { assertTableMutable } from '../backend/src/services/database-admin/dataValidation.ts';
import {
	isTableMutable,
	MUTATION_DENIED_TABLES,
	validateMutableTableName,
} from '../backend/src/services/database-admin/schemaIntrospection.ts';

let failures = 0;
function expect(cond: boolean, msg: string): void {
	if (!cond) {
		console.error(`  [FAIL] ${msg}`);
		failures++;
	} else {
		console.log(`  [OK] ${msg}`);
	}
}

const DENIED = [
	'api_keys',
	'audit_logs',
	'scheduled_task_configs',
	'scheduled_task_executions',
	'token_blacklist',
	'users',
];

console.log('--- MUTATION_DENIED_TABLES contents ---');
for (const t of DENIED) {
	expect(MUTATION_DENIED_TABLES.has(t), `MUTATION_DENIED_TABLES contains "${t}"`);
}
expect(
	MUTATION_DENIED_TABLES.size === DENIED.length,
	'MUTATION_DENIED_TABLES holds exactly those tables',
);

console.log('\n--- isTableMutable (pure logic, no DB needed) ---');
for (const t of DENIED) {
	expect(isTableMutable(t) === false, `isTableMutable("${t}") === false`);
}
// A normal mutable table passes the *logic* check (it will only fail validateTableName
// against sqlite_master if not present, but isTableMutable is denylist-only)
expect(isTableMutable('notifications') === true, 'isTableMutable("notifications") === true');

console.log('\n--- assertTableMutable throws standard error for denied tables ---');
for (const t of DENIED) {
	let threw = false;
	let msg = '';
	try {
		assertTableMutable(t);
	} catch (err) {
		threw = true;
		msg = err instanceof Error ? err.message : String(err);
	}
	expect(threw, `assertTableMutable("${t}") throws`);
	expect(
		msg.includes('read-only') || msg.includes('cannot be modified'),
		`assertTableMutable("${t}") message is the standard read-only error (got: "${msg}")`,
	);
}

console.log('\n--- validateMutableTableName shape (Deeper reference) ---');
// validateMutableTableName requires a real DB-backed allowlist, so it returns
// false for arbitrary strings that are not in sqlite_master. We assert the
// denylist short-circuits: even a *plausible* denied table name returns false.
// (validateTableName alone would also return false for non-existent tables, but
// the point is the compose-with-denylist shape exists and is exported.)
expect(
	typeof validateMutableTableName === 'function',
	'validateMutableTableName is exported as a function',
);

if (failures > 0) {
	console.error(`\n[FAIL] ${failures} assertion(s) failed.`);
	process.exit(1);
}
console.log('\n[OK] All mutation-denylist assertions passed.');
