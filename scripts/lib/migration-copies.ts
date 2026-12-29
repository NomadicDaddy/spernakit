import { Database } from 'bun:sqlite';

import { splitStatements, turnsForeignKeysOff } from '../../backend/src/db/migrate/statements.ts';
import { executeStatements } from './migrate/statements.ts';

/** A migration as the runner reads it. */
interface Migration {
	name: string;
	sql: string;
}

interface CopyReport {
	copies: number;
	errors: string[];
	/** Copy steps that passed only because a person checked them. */
	reviewed: number;
}

/** Copy steps that a person has checked, because this can't read them: migration, then table, then the reason. */
type CheckedCopies = Record<string, Record<string, string>>;

/** Any way to write into the new table. Only the form of READABLE is read; every other one needs a person. */
const COPY =
	/\bINTO\s+(?:[`"[]?\w+[`"\]]?\s*\.\s*)?[`"[]?__new_(\w+)|\bCREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:[`"[]?\w+[`"\]]?\s*\.\s*)?[`"[]?__new_(\w+)[`"\]]?\s+AS\b/i;
const READABLE =
	/^INSERT\s+INTO\s+[`"]?__new_\w+[`"]?\s*\([^()]*\)\s*SELECT\s+([\s\S]+?)\s+FROM\s+[`"]?(\w+)[`"]?\s*;?$/i;
const COLUMN = /^(?:"(\w+)"|`(\w+)`|([a-z_]\w*))$/i;
/** A fixed value that somebody wrote on purpose. In double quotes it would be the fault this looks for. */
const VALUE = /^(?:NULL|TRUE|FALSE|CURRENT_(?:DATE|TIME|TIMESTAMP)|-?\d+(?:\.\d+)?|'[^',]*')$/i;
/** Every table without WITHOUT ROWID answers to these. */
const ROW_NUMBER = new Set(['_rowid_', 'oid', 'rowid']);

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
		.query<{ name: string }, [string]>('SELECT name FROM pragma_table_xinfo(?)')
		.all(copy.from);
	const has = new Set([...ROW_NUMBER, ...rows.map(({ name }) => name.toLowerCase())]);
	const errors = copy.columns
		.filter((column) => !has.has(column.toLowerCase()))
		.map(
			(column) =>
				`${where} reads "${column}", which the old table "${copy.from}" doesn't have`,
		);
	return { errors, isUnreadable: false };
}

// The runners refuse such a file, so it's said here and not at the first start.
function pragmaErrors(statements: string[], name: string): string[] {
	try {
		turnsForeignKeysOff(statements, name);
		return [];
	} catch (err) {
		return [err instanceof Error ? err.message : String(err)];
	}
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
	const report: CopyReport = { copies: 0, errors: [], reviewed: 0 };
	const needed = new Set<string>();
	try {
		for (const { name, sql } of migrations) {
			const statements = splitStatements(sql);
			report.errors.push(...pragmaErrors(statements, name));
			for (const statement of statements) {
				const [, into, as] = COPY.exec(statement) ?? [];
				const table = into ?? as;
				if (table !== undefined) {
					report.copies++;
					const found = copyErrors(db, name, statement, table);
					const reason = checked[name]?.[table];
					if (found.isUnreadable && reason) needed.add(`${name} ${table}`);
					else report.errors.push(...found.errors);
					// Not applied: SQLite would take the name as text, or stop with less to go by.
					if (found.errors.length > 0 && !found.isUnreadable) continue;
				}
				// As the runner does it, which skips what is there already.
				executeStatements(db, [statement]);
			}
		}
	} catch (err) {
		report.errors.push(`a migration can't be applied to an empty database: ${String(err)}`);
	} finally {
		db.close();
	}
	report.reviewed = needed.size;
	report.errors.push(...idleReasons(checked, needed));
	return report;
}

export { checkMigrationCopies };
export type { CheckedCopies, CopyReport, Migration };
