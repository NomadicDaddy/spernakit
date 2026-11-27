/**
 * Closing a bun:sqlite connection so that it is really closed.
 *
 * bun:sqlite's close() leaves the connection open, holding the database, -wal and -shm files,
 * while any statement prepared on it has not been finalized (SQLite's close_v2). Drizzle's
 * bun-sqlite driver prepares a statement for every query and never finalizes it, and the
 * database-admin services do the same through their raw and read-only clients.
 *
 * Without this, a closed connection lingered until a later garbage collection happened to collect
 * the last of them, and a forced collection is not enough: the engine scans the stack
 * conservatively, so a statement can survive one. On Windows the open handle kept every regression
 * gate's temp database undeletable, and it left the file open when a restore removes the -wal and
 * -shm files and copies a backup over the database.
 *
 * So each connection records the statements prepared on it, weakly, and closing finalizes every
 * one still alive before close(). A collected statement leaves the record on its own.
 *
 * @module closeSqlite
 */
import type { Database, SQLQueryBindings, Statement } from 'bun:sqlite';

const liveStatements = new WeakMap<Database, Set<WeakRef<Statement>>>();
const forget = new FinalizationRegistry<{ live: Set<WeakRef<Statement>>; ref: WeakRef<Statement> }>(
	({ live, ref }) => {
		live.delete(ref);
	},
);

/**
 * Record every statement later prepared on a connection, so closeSqliteNow can finalize it.
 * Call once, right after the connection is opened and before anything prepares on it.
 *
 * @param database - The connection to track.
 */
function trackStatements(database: Database): void {
	const live = new Set<WeakRef<Statement>>();
	liveStatements.set(database, live);
	const prepare = database.prepare.bind(database);
	const tracked = <ReturnType, ParamsType extends SQLQueryBindings | SQLQueryBindings[]>(
		sql: string,
		params?: ParamsType,
	) => {
		const statement =
			params === undefined
				? prepare<ReturnType, ParamsType>(sql)
				: prepare<ReturnType, ParamsType>(sql, params);
		const ref = new WeakRef<Statement>(statement);
		live.add(ref);
		forget.register(statement, { live, ref });
		return statement;
	};
	database.prepare = tracked;
}

/**
 * Finalize every statement still alive on a connection, then close it, so the connection and its
 * database files are released at once.
 *
 * @param database - The connection to close.
 */
function closeSqliteNow(database: Database): void {
	const live = liveStatements.get(database);
	if (live) {
		for (const ref of live) ref.deref()?.finalize();
		live.clear();
		liveStatements.delete(database);
	}
	database.close();
}

export { closeSqliteNow, trackStatements };
