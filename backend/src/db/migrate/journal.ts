import { readFileSync } from 'node:fs';

import { listMigrationSqlFiles } from './discovery.ts';

interface JournalEntry {
	breakpoints: boolean;
	idx: number;
	tag: string;
	version: string;
	when: number;
}

interface DrizzleJournal {
	dialect: string;
	entries: JournalEntry[];
	version: string;
}

/**
 * Read the migration journal. Only a journal that does not exist (ENOENT) reads as null; one that
 * exists but cannot be read or parsed throws, so startup never mistakes an unreadable journal for
 * a missing one.
 *
 * @param journalPath - The journal file
 * @returns The parsed journal, or null when the file does not exist
 * @throws Error naming the path when it exists but cannot be read or parsed
 */
function readJournal(journalPath: string): DrizzleJournal | null {
	let text: string;
	try {
		text = readFileSync(journalPath, 'utf8');
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
		throw new Error(
			`Failed to read migration journal at ${journalPath}: ${err instanceof Error ? err.message : String(err)}`,
			{ cause: err },
		);
	}
	try {
		return JSON.parse(text) as DrizzleJournal;
	} catch (err) {
		throw new Error(
			`Failed to parse migration journal at ${journalPath}: ${err instanceof Error ? err.message : String(err)}`,
			{ cause: err },
		);
	}
}

/**
 * Refuse a missing or empty journal while the migrations folder holds .sql files. Without this the
 * runner treated "no journal" as "nothing to do", so migration files the journal had lost were
 * never applied and never reported. A folder that does not exist, or holds no .sql files, with no
 * journal is a genuine no-op; a folder that exists but cannot be listed throws.
 *
 * @param journalPath - Where the journal was read from, for the message
 * @param journal - The parsed journal, or null when the file is missing
 * @param migrationsDir - The managed migrations folder
 * @throws Error naming the journal path and the unlisted .sql files
 */
function assertJournalCoversMigrations(
	journalPath: string,
	journal: DrizzleJournal | null,
	migrationsDir: string,
): void {
	if (journal && journal.entries.length > 0) return;
	const sqlFiles = listMigrationSqlFiles(migrationsDir);
	if (sqlFiles === null || sqlFiles.length === 0) return;
	const state = journal ? 'has no entries' : 'is missing';
	throw new Error(
		`Migration drift: the journal at ${journalPath} ${state} but ${String(sqlFiles.length)} .sql ` +
			`file(s) exist: ${sqlFiles.join(', ')}. Startup refused; nothing was applied.`,
	);
}

export { assertJournalCoversMigrations, type DrizzleJournal, type JournalEntry, readJournal };
