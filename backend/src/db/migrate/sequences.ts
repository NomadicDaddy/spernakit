import { type Database } from 'bun:sqlite';

/** The highest id each AUTOINCREMENT table has given out, by table name. */
type IssuedIds = Map<string, number>;

/**
 * Read the highest id every AUTOINCREMENT table has given out. SQLite forgets it when a migration
 * rebuilds a table (create, copy, drop, rename), and would then give the id of a deleted row to
 * the next new one.
 *
 * @param db - The migration connection
 * @returns The ids by table name; empty while the database has no AUTOINCREMENT table
 */
function readIssuedIds(db: Database): IssuedIds {
	const hasSequences = db
		.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'sqlite_sequence'")
		.get();
	if (!hasSequences) return new Map();
	const rows = db.query('SELECT name, seq FROM sqlite_sequence').all() as {
		name: string;
		seq: number;
	}[];
	return new Map(rows.map(({ name, seq }) => [name, seq]));
}

/**
 * Put back what a rebuild forgot: no table's counter may stand lower than before the migration.
 * Runs inside the migration's transaction. A table that is gone, or no longer counts, is left out.
 *
 * @param db - The migration connection
 * @param before - What readIssuedIds returned before the migration
 */
function keepIssuedIds(db: Database, before: IssuedIds): void {
	const after = readIssuedIds(db);
	const isCounting = db.query(
		"SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ? AND sql LIKE '%AUTOINCREMENT%'",
	);
	for (const [name, issued] of before) {
		const current = after.get(name);
		if ((current ?? 0) >= issued || !isCounting.get(name)) continue;
		// A rebuild that copied no row leaves no counter at all, and SQLite allows no upsert here.
		if (current === undefined) {
			db.query('INSERT INTO sqlite_sequence (name, seq) VALUES (?, ?)').run(name, issued);
		} else {
			db.query('UPDATE sqlite_sequence SET seq = ? WHERE name = ?').run(issued, name);
		}
	}
}

export { keepIssuedIds, readIssuedIds };
