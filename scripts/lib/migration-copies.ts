import { Database } from 'bun:sqlite';

import { splitStatements } from './migrate/statements.ts';

/** A migration as the runner reads it. */
interface Migration {
	name: string;
	sql: string;
}

interface CopyReport {
	copies: number;
	errors: string[];
}

/** Copy steps that a person has checked, because this can't read them: migration, then table, then the reason. */
type CheckedCopies = Record<string, Record<string, string>>;

const COPY = /^INSERT\s+INTO\s+[`"]?__new_(\w+)[`"]?/i;
const READABLE =
	/^INSERT\s+INTO\s+[`"]?__new_\w+[`"]?\s*\([^()]*\)\s*SELECT\s+([\s\S]+?)\s+FROM\s+[`"]?(\w+)[`"]?\s*;?$/i;
const COLUMN = /^(?:"(\w+)"|`(\w+)`|([a-z_]\w*))$/i;
/** A fixed value that somebody wrote on purpose. In double quotes it would be the fault this looks for. */
const VALUE = /^(?:NULL|TRUE|FALSE|-?\d+(?:\.\d+)?|'[^',]*')$/i;

/**
 * The columns that a copy step reads.
 *
 * @param statement - The step
 * @returns The old table and its columns, or null when something other than plain column names stands there
 */
function readCopy(statement: string): { columns: string[]; from: string } | null {
	const [, list = '', from = ''] = READABLE.exec(statement) ?? [];
	const items = list.split(',').map((item) => item.trim());
	const columns = items
		.filter((item) => !VALUE.test(item))
		.map((item) => {
			const [, quoted, ticked, bare] = COLUMN.exec(item) ?? [];
			return quoted ?? ticked ?? bare;
		});
	return from && columns.every((column) => column !== undefined) ? { columns, from } : null;
}

function copyErrors(
	db: Database,
	migration: string,
	statement: string,
	table: string,
): { errors: string[]; isUnreadable: boolean } {
	const copy = readCopy(statement);
	const where = `${migration}: the copy into "${table}"`;
	if (!copy) {
		const error = `${where} has more than plain column names; check it and name it with a reason`;
		return { errors: [error], isUnreadable: true };
	}
	const rows = db
		.query<{ name: string }, [string]>('SELECT name FROM pragma_table_info(?)')
		.all(copy.from);
	const has = new Set(rows.map(({ name }) => name));
	const errors = copy.columns
		.filter((column) => !has.has(column))
		.map(
			(column) =>
				`${where} reads "${column}", which the old table "${copy.from}" doesn't have`,
		);
	return { errors, isUnreadable: false };
}

// A reason that no copy step needs anymore would hide the next one.
function idleReasons(checked: CheckedCopies, needed: Set<string>): string[] {
	return Object.entries(checked).flatMap(([name, tables]) =>
		Object.keys(tables)
			.filter((table) => !needed.has(`${name} ${table}`))
			.map((table) => `${name}: "${table}" is named as checked, but no copy step needs it`),
	);
}

/**
 * Apply the migrations in order to an empty database and compare what each copy step reads with the columns the
 * old table has at that moment. SQLite takes an unknown name in double quotes as text, so a copy step that names a
 * column the old table lacks fails nowhere: every old row gets the column's name as its value.
 *
 * @param migrations - All of them, in order
 * @param checked - Steps this can't read, each with a person's reason
 * @returns How many copy steps there are, and what is wrong with them
 */
function checkMigrationCopies(migrations: Migration[], checked: CheckedCopies = {}): CopyReport {
	const db = new Database(':memory:');
	const report: CopyReport = { copies: 0, errors: [] };
	const needed = new Set<string>();
	try {
		for (const { name, sql } of migrations)
			for (const statement of splitStatements(sql)) {
				const table = COPY.exec(statement)?.[1];
				if (table !== undefined) {
					report.copies++;
					const found = copyErrors(db, name, statement, table);
					const reason = checked[name]?.[table];
					if (found.isUnreadable && reason) needed.add(`${name} ${table}`);
					else report.errors.push(...found.errors);
					// Not applied: SQLite would take the name as text, or stop with less to go by.
					if (found.errors.length > 0 && !found.isUnreadable) continue;
				}
				db.run(statement);
			}
	} catch (err) {
		report.errors.push(`a migration can't be applied to an empty database: ${String(err)}`);
	} finally {
		db.close();
	}
	report.errors.push(...idleReasons(checked, needed));
	return report;
}

export { checkMigrationCopies };
export type { CheckedCopies, CopyReport, Migration };
