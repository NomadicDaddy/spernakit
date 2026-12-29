import type { Database } from 'bun:sqlite';

/** A person's notes before a statement: line comments, block comments and blank space. */
const LEADING_NOTES = /^(?:\s+|--[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/)+/;
const NOTES = /--[^\n]*|\/\*[\s\S]*?\*\//g;
const FOREIGN_KEYS = /\bPRAGMA\s+(?:\w+\s*\.\s*)?foreign_keys\b/i;
const FOREIGN_KEYS_ALONE =
	/^PRAGMA\s+(?:\w+\s*\.\s*)?foreign_keys\s*(?:=\s*(\w+)|\(\s*(\w+)\s*\))\s*;?$/i;
const OFF = new Set(['0', 'false', 'no', 'off']);

/**
 * The statements of a migration or rollback file, without the notes that stand before them. The runners look at how a
 * statement begins. A note before `PRAGMA foreign_keys=OFF` once hid it: foreign keys stayed on, and dropping the old
 * table of a rebuild deleted every row that hung on it, without an error.
 *
 * @param sql - The file
 * @returns The statements between Drizzle's breakpoints
 */
function splitStatements(sql: string): string[] {
	return sql
		.split('--> statement-breakpoint')
		.map((part) => part.replace(LEADING_NOTES, '').trim())
		.filter((statement) => statement.length > 0);
}

/** Whether this is the pragma, which the runner sets outside the transaction, because SQLite ignores it inside. */
function isForeignKeysPragma(statement: string): boolean {
	return FOREIGN_KEYS.test(statement);
}

/**
 * Turn foreign keys off before a migration that rebuilds a table, outside its transaction.
 *
 * @param db - The open database
 * @param statements - All statements of the migration
 * @param file - The migration, for the refusal
 * @returns Whether they were turned off, so that the caller turns them on again
 * @throws When the pragma shares a piece with other statements, which would be skipped along with it
 */
function prepareForeignKeys(db: Database, statements: string[], file: string): boolean {
	const values = statements.filter(isForeignKeysPragma).map((statement) => {
		const alone = FOREIGN_KEYS_ALONE.exec(statement.replace(NOTES, '').trim());
		if (!alone)
			throw new Error(
				`${file}: PRAGMA foreign_keys has to stand alone between two breakpoints, and nothing was changed: ${statement.slice(0, 100)}`,
			);
		return (alone[1] ?? alone[2] ?? '').toLowerCase();
	});
	const isOff = values.some((value) => OFF.has(value));
	if (isOff) db.exec('PRAGMA foreign_keys = OFF');
	return isOff;
}

/** Turn foreign keys on again after a migration that ran without them. */
function restoreForeignKeys(db: Database, wereDisabled: boolean): void {
	if (wereDisabled) db.exec('PRAGMA foreign_keys = ON');
}

export { isForeignKeysPragma, prepareForeignKeys, restoreForeignKeys, splitStatements };
