/**
 * Which file a gate reaches that prints a whole-run `[SKIP]`, for GC5's skip-report half.
 *
 * A gate that skips must hand its reason to the runner through `SMOKESTACK_SKIP_REPORT`
 * (gate-conventions.md, "Zero examined items"), or the runner counts the skip as a pass. The print
 * often sits in a library the entry imports (sync-shared-core.ts reaches shared-core/vacuity.ts), so
 * the walk follows the entry's relative `.ts` imports, transitively, within the repository.
 *
 * Both checks read code, never prose. A scanner that knows strings, templates (with `${…}` nested
 * to any depth), regex literals and comments drops every comment and blanks every literal except
 * three kinds: one opening `[SKIP] `, one that is exactly `SMOKESTACK_SKIP_REPORT`, and a relative
 * `.ts` module path. So a print is a `console` call whose first argument opens `[SKIP] `, and taking
 * the variable means code reading it from an environment: `env['…']`, `env.…` (process.env and
 * Bun.env alike) or `env[KEY]` where `KEY` is bound to the name, none of them only deleted or
 * assigned, or a destructuring from one with the name as a key. A help string quoting either, code
 * that only prints the name and a default value that happens to be it count for neither. A marker
 * held in a variable before it's printed isn't seen.
 *
 * smokestack owns this file and delivers it with `bun run shared-core:write`. Change it in
 * smokestack; every repository that takes it holds a byte-identical copy.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

const VARIABLE = 'SMOKESTACK_SKIP_REPORT';

/** `import … from './x.ts'` and `export … from '../y.ts'`: relative TypeScript modules only. */
const RELATIVE_IMPORT = /\b(?:import|export)\b[^'"`;]*?\bfrom\s*'(\.{1,2}\/[^']+\.ts)'/gu;

/** A console call whose first argument is a literal opening with the skip marker. */
const SKIP_PRINT = /\bconsole\s*\.\s*\w+\s*\(\s*'\[SKIP\] '/u;

/** The variable indexed on an environment: `env['…']` or `env.…`. A read only if `reads` says so. */
const ACCESS = `\\benv\\s*(?:\\[\\s*'${VARIABLE}'\\s*\\]|\\.\\s*${VARIABLE}\\b)`;

/** A destructuring from an environment, `{ … } = …env`, capturing what is inside the braces. */
const DESTRUCTURED = /\{([^{}]*)\}\s*=\s*(?:[\w$]+\s*\.\s*)*env\b/gu;

/** The variable as a property key inside those braces, not a default value or a rename target. */
const KEY_POSITION = new RegExp(
	`(?:^|,)\\s*(?:${VARIABLE}|\\[\\s*'${VARIABLE}'\\s*\\])\\s*(?=[:=,]|$)`,
	'u',
);

/** Whether some match of `access` in `code` reads it: not the operand of `delete`, not assigned. */
function reads(code: string, access: string): boolean {
	for (const match of code.matchAll(new RegExp(access, 'gu'))) {
		const before = code.slice(Math.max(0, match.index - 80), match.index);
		const after = code.slice(match.index + match[0].length);
		if (/\bdelete\s+(?:[\w$]+\s*\.\s*)*$/u.test(before) || /^\s*=(?!=)/u.test(after)) continue;
		return true;
	}
	return false;
}

/** A name bound to the variable's name, which then counts only where it indexes an environment. */
const BINDS_VARIABLE = new RegExp(`\\b(?:const|let|var)\\s+(\\w+)\\s*=\\s*'${VARIABLE}'`, 'gu');

/** What a literal with `content` leaves in the scanned code. */
function kept(content: string): string {
	if (content.startsWith('[SKIP] ')) return "'[SKIP] '";
	if (content === VARIABLE || /^\.{1,2}\/[^'"`\s]+\.ts$/u.test(content)) return `'${content}'`;
	return "''";
}

/** Whether a `/` after `code` opens a regex literal rather than dividing. */
function opensRegex(code: string, afterKeywordParen: boolean): boolean {
	const text = code.trimEnd();
	if (text.endsWith(')')) return afterKeywordParen;
	if (text === '' || /[(,=:[!&|?{};+\-*%<>~^]$/u.test(text)) return true;
	return /\b(?:await|case|delete|else|in|of|return|throw|typeof|void|yield)$/u.test(text);
}

interface Scanned {
	code: string;
	end: number;
}

/** A quoted string or regex literal from `start`: its content and the index past it. */
function quoted(source: string, start: number, close: string): { content: string; end: number } {
	let inClass = false;
	for (let i = start + 1; i < source.length; i += 1) {
		const ch = source[i];
		if (ch === '\\') {
			i += 1;
		} else if (close === '/' && (ch === '[' || ch === ']')) {
			inClass = ch === '[';
		} else if (ch === close && !inClass) {
			return { content: source.slice(start + 1, i), end: i + 1 };
		} else if (ch === '\n') {
			return { content: source.slice(start + 1, i), end: i };
		}
	}
	return { content: source.slice(start + 1), end: source.length };
}

/** A template from `start`: its text with each `${…}` blanked, the code inside them, and its end. */
function template(source: string, start: number): { content: string } & Scanned {
	let content = '';
	let code = '';
	let i = start + 1;
	while (i < source.length) {
		const ch = source[i];
		if (ch === '\\') {
			content += source.slice(i, i + 2);
			i += 2;
		} else if (ch === '`') {
			return { code, content, end: i + 1 };
		} else if (ch === '$' && source[i + 1] === '{') {
			const inner = scan(source, i + 2, true);
			content += '${}';
			code += `${inner.code};`;
			i = inner.end;
		} else {
			content += ch;
			i += 1;
		}
	}
	return { code, content, end: source.length };
}

/** Code from `start`, comments dropped and literals reduced by `kept`; with `nested`, up to its `}`. */
function scan(source: string, start: number, nested: boolean): Scanned {
	let code = '';
	let depth = 0;
	let afterKeywordParen = false;
	const parens: boolean[] = [];
	let i = start;
	while (i < source.length) {
		const ch = source[i] as string;
		const next = source[i + 1];
		if (nested && ch === '}' && depth === 0) return { code, end: i + 1 };
		if (ch === '/' && next === '/') {
			const end = source.indexOf('\n', i);
			i = end === -1 ? source.length : end;
		} else if (ch === '/' && next === '*') {
			const end = source.indexOf('*/', i + 2);
			i = end === -1 ? source.length : end + 2;
			code += ' ';
		} else if (
			ch === "'" ||
			ch === '"' ||
			(ch === '/' && opensRegex(code, afterKeywordParen))
		) {
			const literal = quoted(source, i, ch);
			code += ch === '/' ? '/r/' : kept(literal.content);
			i = literal.end;
		} else if (ch === '`') {
			const literal = template(source, i);
			code += `${kept(literal.content)}${literal.code}`;
			i = literal.end;
		} else {
			if (ch === '{') depth += 1;
			if (ch === '}') depth -= 1;
			if (ch === '(') parens.push(/\b(?:if|while|for|with)\s*$/u.test(code));
			if (ch === ')') afterKeywordParen = parens.pop() ?? false;
			code += ch;
			i += 1;
		}
	}
	return { code, end: source.length };
}

/** `source` as the checks read it: code only. */
function codeOf(source: string): string {
	return scan(source, 0, false).code;
}

/** Whether a gate's own code, comments and prose aside, reads the variable from an environment. */
export function namesSkipReport(source: string): boolean {
	const code = codeOf(source);
	if (reads(code, ACCESS)) return true;
	if ([...code.matchAll(DESTRUCTURED)].some(([, keys]) => KEY_POSITION.test(keys ?? ''))) {
		return true;
	}
	return [...code.matchAll(BINDS_VARIABLE)].some(([, name]) =>
		reads(code, `\\benv\\s*\\[\\s*${name as string}\\s*\\]`),
	);
}

/**
 * The repo-relative path (forward slashes) of the first file, the entry or anything it imports, that
 * prints a whole-run `[SKIP]`; null when none does. Files outside `root` are not followed.
 */
export function findSkipPrinter(root: string, entry: string): null | string {
	const base = resolve(root);
	const queue = [resolve(base, entry)];
	const seen = new Set<string>();
	while (queue.length > 0) {
		const file = queue.shift() as string;
		if (seen.has(file) || !existsSync(file)) continue;
		seen.add(file);
		const code = codeOf(readFileSync(file, 'utf8'));
		if (SKIP_PRINT.test(code)) return relative(base, file).split('\\').join('/');
		for (const match of code.matchAll(RELATIVE_IMPORT)) {
			const next = join(dirname(file), match[1] as string);
			if (!relative(base, next).startsWith('..')) queue.push(next);
		}
	}
	return null;
}
