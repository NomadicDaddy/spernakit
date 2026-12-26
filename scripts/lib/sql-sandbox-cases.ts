/**
 * sql-sandbox-cases.ts
 *
 * What the SQL sandbox runs and how much it answers, for scripts/test-audit-secret-redaction.ts,
 * which has two rows in audit_logs at that point.
 */
import { executeReadOnlyQuery } from '../../backend/src/services/database-admin/queryExecutor.ts';
import { getReadOnlyClient } from '../../backend/src/services/database-admin/rawClient.ts';

type Assert = (condition: boolean, message: string) => void;

/** The server's rule is the only one; the SQL tab checks nothing but an empty field. */
function checkSandboxIsReadOnly(assert: Assert): void {
	const count = 'SELECT COUNT(*) AS n FROM audit_logs';
	const read = executeReadOnlyQuery(`${count};`);
	assert(read.success && read.data.rows[0]?.n === 2, 'the sandbox runs a SELECT statement');

	const insert = "INSERT INTO audit_logs (action) VALUES ('sandbox')";
	const refusals: [string, string][] = [
		[`WITH c AS (${count}) SELECT n FROM c`, 'Only SELECT queries are allowed'],
		[`EXPLAIN ${count}`, 'Only SELECT queries are allowed'],
		[insert, 'Only SELECT queries are allowed'],
		[`${count}; ${insert}`, 'Only single SQL statements are allowed'],
	];
	for (const [sql, reason] of refusals) {
		const answer = executeReadOnlyQuery(sql);
		const error = answer.success ? 'it ran' : answer.error;
		assert(error.startsWith(reason), `the sandbox refuses "${sql}", got: ${error}`);
	}

	let written = 'it was written';
	try {
		getReadOnlyClient().prepare(insert).run();
	} catch (err) {
		written = String(err);
	}
	assert(written.includes('readonly'), `the sandbox connection can't write, got: ${written}`);
	const after = executeReadOnlyQuery(count);
	assert(after.success && after.data.rows[0]?.n === 2, 'no refused statement left a row');
}

/** Whatever the statement says, the answer has at most 1000 rows. */
function checkSandboxRowCap(assert: Assert): void {
	const all =
		'WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 1500) SELECT i FROM n';
	const from = `FROM (${all})`;
	const cases: [string, number][] = [
		[`SELECT i ${from}`, 1000],
		[`SELECT i ${from} -- all of them`, 1000],
		[`SELECT i, (SELECT 1 LIMIT 1) AS one ${from}`, 1000],
		[`SELECT i, 'LIMIT 5' AS label ${from}`, 1000],
		[`SELECT i ${from} LIMIT 1000000`, 1000],
		[`SELECT i ${from} LIMIT 5;`, 5],
	];
	for (const [sql, count] of cases) {
		const answer = executeReadOnlyQuery(sql);
		const rows = answer.success ? answer.data.rowCount : answer.error;
		assert(rows === count, `${sql.replace(all, '…')} gives ${count} rows, got ${rows}`);
	}
	for (const end of ['/*', '\0']) {
		const answer = executeReadOnlyQuery(`SELECT i ${from}) LIMIT 1000000 ${end}`);
		assert(
			!answer.success || answer.data.rowCount <= 1000,
			`a statement that cuts off the cap with ${JSON.stringify(end)} gets more rows`,
		);
	}
	const descending = executeReadOnlyQuery(`SELECT i ${from} ORDER BY i DESC`);
	assert(
		descending.success &&
			descending.data.rows[0]?.i === 1500 &&
			descending.data.rows[999]?.i === 501,
		'the cap keeps the order of the statement',
	);
	const twins = executeReadOnlyQuery('SELECT 1 AS id, 2 AS id');
	assert(
		twins.success && JSON.stringify(Object.values(twins.data.rows[0] ?? {})) === '[1,2]',
		`two columns of one name both arrive, got ${JSON.stringify(twins)}`,
	);
	const twinSecrets = executeReadOnlyQuery(
		"SELECT 'a' AS password_hash, 'b' AS password_hash, 1 AS is_encrypted, 'c' AS value, 'd' AS value",
	);
	assert(
		twinSecrets.success &&
			Object.values(twinSecrets.data.rows[0] ?? {}).filter((v) => v === '[REDACTED]')
				.length === 4,
		`the second of two secret columns is redacted too, got ${JSON.stringify(twinSecrets)}`,
	);
	const joined = executeReadOnlyQuery(
		"SELECT a.value, a.is_encrypted, b.value, b.is_encrypted FROM (SELECT 'plain' AS value, 0 AS is_encrypted) a, (SELECT 'cipher' AS value, 1 AS is_encrypted) b",
	);
	assert(
		joined.success &&
			JSON.stringify(Object.values(joined.data.rows[0] ?? {})) ===
				'["[REDACTED]",0,"[REDACTED]",1]',
		`one set flag of two redacts both values, got ${JSON.stringify(joined)}`,
	);
}

/** Every case of the sandbox. */
function sqlSandbox(assert: Assert): void {
	checkSandboxIsReadOnly(assert);
	checkSandboxRowCap(assert);
}

export { sqlSandbox };
