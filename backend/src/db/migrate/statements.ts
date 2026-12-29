import type { Database } from 'bun:sqlite';

/** A person's notes before a statement: line comments, block comments and blank space. */
const LEADING_NOTES = /^(?:\s+|--[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/)+/;
/** Quoted text, quoted names and comments, each taken whole, so that a dash in a text starts no comment. */
const QUOTED_OR_NOTE =
	/'(?:[^']|'')*'|"(?:[^"]|"")*"|`(?:[^`]|``)*`|\[[^\]]*\]|--[^\n]*|\/\*[\s\S]*?(?:\*\/|$)/g;
/** The pragma however it is spelled: SQLite also takes its name, and that of the schema, in any quotes. */
const FOREIGN_KEYS = /\bPRAGMA\s*(?:['"`[]?\w+['"`\]]?\s*\.\s*)?['"`[]?foreign_keys\b/i;
const PLAIN_FOREIGN_KEYS =
	/^PRAGMA\s+(?:\w+\s*\.\s*)?foreign_keys\s*(?:=\s*(\w+)|\(\s*(\w+)\s*\))\s*;?$/i;
const SWITCH = new Map([
	['0', false],
	['1', true],
	['false', false],
	['no', false],
	['off', false],
	['on', true],
	['true', true],
	['yes', true],
]);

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

/** The commands alone: whoever only writes about the pragma, in a comment or a text, doesn't set it. */
function commandsOf(statement: string): string {
	return statement
		.replace(QUOTED_OR_NOTE, (part) => {
			if (part.startsWith('--') || part.startsWith('/*')) return ' ';
			// A text of one word stays: SQLite takes it as the pragma's name, too.
			return part.startsWith("'") && !/^'\w+'$/.test(part) ? "''" : part;
		})
		.trim();
}

/** Whether this is the pragma, which the runner sets outside the transaction, because SQLite ignores it inside. */
function isForeignKeysPragma(statement: string): boolean {
	return FOREIGN_KEYS.test(commandsOf(statement));
}

/**
 * Whether a migration turns foreign keys off. Only the plain spellings count. SQLite takes more, and reads every word
 * it doesn't know as off, so a guess here could leave them on and cost rows.
 *
 * @param statements - All statements of the migration
 * @param file - The migration, for the refusal
 * @returns Whether it does
 * @throws When the pragma is spelled otherwise, or shares a piece with other statements, which would be skipped with it
 */
function turnsForeignKeysOff(statements: string[], file: string): boolean {
	const values = statements.filter(isForeignKeysPragma).map((statement) => {
		const [, assigned, called] = PLAIN_FOREIGN_KEYS.exec(commandsOf(statement)) ?? [];
		const value = SWITCH.get((assigned ?? called ?? '').toLowerCase());
		if (value === undefined)
			throw new Error(
				`${file}: PRAGMA foreign_keys has to stand alone between two breakpoints, as =OFF or =ON. Nothing was run. Found: ${statement.slice(0, 100)}`,
			);
		return value;
	});
	return values.includes(false);
}

/** Turn foreign keys off for a migration that asks for it, outside its transaction. Returns whether it did. */
function prepareForeignKeys(db: Database, statements: string[], file: string): boolean {
	const isOff = turnsForeignKeysOff(statements, file);
	if (isOff) db.exec('PRAGMA foreign_keys = OFF');
	return isOff;
}

/** Turn foreign keys on again after a migration that ran without them. */
function restoreForeignKeys(db: Database, wereDisabled: boolean): void {
	if (wereDisabled) db.exec('PRAGMA foreign_keys = ON');
}

export {
	isForeignKeysPragma,
	prepareForeignKeys,
	restoreForeignKeys,
	splitStatements,
	turnsForeignKeysOff,
};
