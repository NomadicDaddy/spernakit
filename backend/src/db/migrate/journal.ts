import { existsSync, readdirSync, readFileSync } from 'node:fs';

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

function readJournal(journalPath: string): DrizzleJournal | null {
	if (!existsSync(journalPath)) {
		return null;
	}
	try {
		return JSON.parse(readFileSync(journalPath, 'utf8')) as DrizzleJournal;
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
 * never applied and never reported. A folder with no .sql files and no journal is a genuine no-op.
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
	if (!existsSync(migrationsDir)) return;
	const sqlFiles = readdirSync(migrationsDir).filter((f) => f.endsWith('.sql'));
	if (sqlFiles.length === 0) return;
	const state = journal ? 'has no entries' : 'is missing';
	throw new Error(
		`Migration drift: the journal at ${journalPath} ${state} but ${String(sqlFiles.length)} .sql ` +
			`file(s) exist: ${sqlFiles.join(', ')}. Startup refused; nothing was applied.`,
	);
}

export { assertJournalCoversMigrations, type DrizzleJournal, type JournalEntry, readJournal };
