import { type Database } from 'bun:sqlite';

/**
 * Run SQLite's integrity and foreign-key checks.
 *
 * foreign_key_check throws instead of listing rows when a foreign key refers to columns without a
 * unique index. That is a failed check like any other, so it is reported as one.
 *
 * CHECK constraints are switched on first: integrity_check skips them while a migration has left
 * ignore_check_constraints on, and that setting outlives its transaction.
 *
 * @param db - The connection to check, inside a transaction or not
 * @returns One sentence per problem, empty when the database passes
 */
function validateDatabaseIntegrity(db: Database): string[] {
	const errors: string[] = [];

	db.exec('PRAGMA ignore_check_constraints = OFF');

	const integrityResult = db
		.query<{ integrity_check: string }, []>('PRAGMA integrity_check')
		.all();
	for (const row of integrityResult) {
		if (row.integrity_check !== 'ok') {
			errors.push(`Integrity check failed: ${row.integrity_check}`);
		}
	}

	try {
		const violations = db.query('PRAGMA foreign_key_check').all();
		if (violations.length > 0) {
			errors.push(`Foreign key constraint violations found: ${violations.length} row(s)`);
		}
	} catch (err) {
		errors.push(
			`Foreign key check failed: ${err instanceof Error ? err.message : String(err)}`,
		);
	}

	return errors;
}

export { validateDatabaseIntegrity };
