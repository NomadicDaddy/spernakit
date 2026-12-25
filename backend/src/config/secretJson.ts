import { readFileSync } from 'node:fs';

/**
 * Parse a JSON file that holds credentials. The parser's own message can quote the text it stopped
 * at, so a failure names only the file: no parser message, and no `cause` for a logger to unfold.
 *
 * @param filePath - File to read
 * @param label - What the file is, as the start of the error message
 * @returns The parsed content
 */
function readSecretJson(filePath: string, label: string): unknown {
	const text = readFileSync(filePath, 'utf8');
	try {
		return JSON.parse(text);
	} catch {
		throw new Error(
			`${label} ${filePath} is not valid JSON. Look for a missing comma, quote or bracket.`,
		);
	}
}

export { readSecretJson };
