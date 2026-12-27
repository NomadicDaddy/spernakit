/**
 * SQL statement handling for migrations: splitting, idempotency rewrites,
 * foreign-key handling, execution, and post-migration integrity checks.
 */
import type { Database } from 'bun:sqlite';

/**
 * Split SQL into statements using drizzle breakpoints.
 * Drizzle uses --> statement-breakpoint as a delimiter.
 */
export function splitStatements(sql: string): string[] {
	return sql
		.split('--> statement-breakpoint')
		.map((s) => s.trim())
		.filter((s) => s.length > 0);
}

/**
 * Make a DDL statement idempotent by adding IF [NOT] EXISTS where applicable.
 * This lets a migration run on a database that already has part of its schema, such as one created
 * with db:push. A migration that fails halfway leaves nothing behind: SQLite's DDL is transactional.
 *
 * Handles:
 * - CREATE TABLE -> CREATE TABLE IF NOT EXISTS
 * - CREATE INDEX -> CREATE INDEX IF NOT EXISTS
 * - CREATE UNIQUE INDEX -> CREATE UNIQUE INDEX IF NOT EXISTS
 * - DROP TABLE -> DROP TABLE IF EXISTS
 * - DROP INDEX -> DROP INDEX IF EXISTS
 */
function makeStatementIdempotent(statement: string): string {
	// Skip if already has IF NOT EXISTS or IF EXISTS
	if (/IF\s+(?:NOT\s+)?EXISTS/i.test(statement)) {
		return statement;
	}

	// CREATE TABLE `name` -> CREATE TABLE IF NOT EXISTS `name`
	if (/^CREATE\s+TABLE\s+/i.test(statement)) {
		return statement.replace(/^CREATE\s+TABLE\s+/i, 'CREATE TABLE IF NOT EXISTS ');
	}

	// CREATE UNIQUE INDEX `name` -> CREATE UNIQUE INDEX IF NOT EXISTS `name`
	if (/^CREATE\s+UNIQUE\s+INDEX\s+/i.test(statement)) {
		return statement.replace(
			/^CREATE\s+UNIQUE\s+INDEX\s+/i,
			'CREATE UNIQUE INDEX IF NOT EXISTS ',
		);
	}

	// CREATE INDEX `name` -> CREATE INDEX IF NOT EXISTS `name`
	if (/^CREATE\s+INDEX\s+/i.test(statement)) {
		return statement.replace(/^CREATE\s+INDEX\s+/i, 'CREATE INDEX IF NOT EXISTS ');
	}

	// DROP TABLE `name` -> DROP TABLE IF EXISTS `name`
	if (/^DROP\s+TABLE\s+/i.test(statement)) {
		return statement.replace(/^DROP\s+TABLE\s+/i, 'DROP TABLE IF EXISTS ');
	}

	// DROP INDEX `name` -> DROP INDEX IF EXISTS `name`
	if (/^DROP\s+INDEX\s+/i.test(statement)) {
		return statement.replace(/^DROP\s+INDEX\s+/i, 'DROP INDEX IF EXISTS ');
	}

	return statement;
}

/**
 * Check if an ALTER TABLE ADD COLUMN statement targets a column that already exists.
 * Returns true if the column already exists (statement should be skipped).
 */
function alterColumnExists(db: Database, statement: string): boolean {
	const match = statement.match(
		/^ALTER\s+TABLE\s+[`"']?(\w+)[`"']?\s+ADD\s+(?:COLUMN\s+)?[`"']?(\w+)[`"']?/i,
	);
	if (!match) {
		return false;
	}

	const [, tableName, columnName] = match;
	try {
		const columns = db.query<{ name: string }, []>(`PRAGMA table_info(\`${tableName}\`)`).all();
		return columns.some((col) => col.name === columnName);
	} catch {
		return false;
	}
}

/**
 * Disable foreign keys before running migrations that contain the Drizzle
 * table-recreation pattern. Returns true if they were disabled so the caller
 * can restore them afterward.
 */
export function prepareForeignKeys(db: Database, statements: string[]): boolean {
	const hasFkOff = statements.some((s) => /^PRAGMA\s+foreign_keys\s*=\s*OFF/i.test(s));
	if (hasFkOff) {
		db.exec('PRAGMA foreign_keys = OFF');
	}
	return hasFkOff;
}

/** Re-enable foreign keys after a migration that disabled them. No-op otherwise. */
export function restoreForeignKeys(db: Database, wereDisabled: boolean): void {
	if (wereDisabled) {
		db.exec('PRAGMA foreign_keys = ON');
	}
}

/**
 * Execute a migration's statements inside the current transaction. Skips
 * PRAGMA foreign_keys (handled out-of-transaction) and idempotently skips
 * ALTER TABLE ADD COLUMN when the column already exists. Returns the
 * count of statements processed (including skipped ones).
 */
export function executeStatements(db: Database, statements: string[]): number {
	let statementCount = 0;
	for (const statement of statements) {
		if (/^PRAGMA\s+foreign_keys/i.test(statement)) {
			statementCount++;
			continue;
		}
		if (/^ALTER\s+TABLE\s+/i.test(statement) && alterColumnExists(db, statement)) {
			console.log(`    Skipped (already exists): ${statement.substring(0, 80)}...`);
			statementCount++;
			continue;
		}
		try {
			db.exec(makeStatementIdempotent(statement));
			statementCount++;
		} catch (err) {
			console.error(`    Failed statement: ${statement.substring(0, 100)}...`);
			throw err;
		}
	}
	return statementCount;
}

/**
 * Integrity and foreign-key checks for a migration, run inside its transaction before COMMIT.
 * A failure throws, so the caller rolls the migration back together with its journal row
 * instead of committing a broken schema and recording it as applied. foreign_key_check
 * matters most after a table rebuild that ran with foreign keys off, which SQLite does not
 * enforce while they are off. CHECK constraints are switched on first, because integrity_check
 * skips them while a migration has left ignore_check_constraints on.
 */
export function assertMigrationIntegrity(db: Database, tag: string): void {
	db.exec('PRAGMA ignore_check_constraints = OFF');
	const integrityResult = db.query('PRAGMA integrity_check').get() as {
		integrity_check: string;
	} | null;
	if (integrityResult?.integrity_check !== 'ok') {
		console.error(
			`    ❌ Integrity check failed in migration ${tag}: ${integrityResult?.integrity_check ?? 'unknown'}`,
		);
		throw new Error(`Database integrity check failed in migration ${tag}`);
	}
	const violations = db.query('PRAGMA foreign_key_check').all();
	if (violations.length > 0) {
		console.error(
			`    ❌ Foreign key check failed in migration ${tag}: ${violations.length} violation(s)`,
		);
		throw new Error(
			`Foreign key check failed in migration ${tag}: ${violations.length} violation(s)`,
		);
	}
}
