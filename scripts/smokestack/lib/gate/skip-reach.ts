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
 * `.ts` module path. So a print is a `console` call whose first argument opens `[SKIP] `: a literal,
 * a template that opens with one (or opens with an expression that does, so `${`[SKIP] …`}` counts),
 * or a name bound to one in the same file, as the whole argument, the first operand of a `+` or a
 * template's opening expression. Taking the variable means code reading it from an environment: `env['…']`
 * or `env.…`, each also through `?.` (process.env and Bun.env alike), or `env[KEY]` where `KEY` is
 * bound to the name, typed or not, or is the `SKIP_REPORT` constant imported from the runner's
 * skip-report.ts; none of them only deleted or assigned. A destructuring from an environment with the
 * name as a key counts too. A help string quoting either, code that only prints the name and a
 * default value that happens to be it count for neither. A marker assembled at runtime, imported
 * from another module, or printed through an alias of `console` isn't seen (gate-conventions.md
 * lists all three as limits).
 *
 * smokestack owns this file and delivers it with `bun run shared-core:write`. Change it in
 * smokestack; every repository that takes it holds a byte-identical copy.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

const VARIABLE = 'SMOKESTACK_SKIP_REPORT';

/** `import … from './x.ts'` and `export … from '../y.ts'`: relative TypeScript modules only. */
const RELATIVE_IMPORT = /\b(?:import|export)\b[^'"`;]*?\bfrom\s*'(\.{1,2}\/[^']+\.ts)'/gu;

/** The opening of a console call's first argument, past any parentheses around it. */
const CONSOLE_ARGUMENT = '\\bconsole\\s*\\.\\s*\\w+\\s*\\(\\s*(?:\\(\\s*)*';

/** A console call whose first argument is a literal opening with the skip marker. */
const SKIP_PRINT = new RegExp(`${CONSOLE_ARGUMENT}'\\[SKIP\\] '`, 'u');

/** The variable indexed on an environment, `env['…']` or `env.…`, either through `?.`. */
const ACCESS = `\\benv\\s*(?:\\?\\.\\s*)?\\[\\s*'${VARIABLE}'\\s*\\]|\\benv\\s*\\??\\.\\s*${VARIABLE}\\b`;

/** An environment indexed by `name`, `env[name]` or `env?.[name]`. */
function indexedBy(name: string): string {
	return `\\benv\\s*(?:\\?\\.\\s*)?\\[\\s*${name}\\s*\\]`;
}

/**
 * The names bound by `const`, `let` or `var`, typed or not, to a kept literal whose text, after its
 * opening quote, matches the regex source `opening`.
 */
function bindings(code: string, opening: string): string[] {
	const binding = new RegExp(
		`\\b(?:const|let|var)\\s+(\\w+)\\s*(?::[^=;]+)?=\\s*'${opening}`,
		'gu',
	);
	return [...code.matchAll(binding)].map(([, name]) => name as string);
}

/** `import { … } from '…/skip-report.ts'`, a value import, capturing what is inside the braces. */
const SKIP_REPORT_IMPORT =
	/\bimport\s*\{([^}]*)\}\s*from\s*'\.{1,2}\/(?:[^']*\/)?skip-report\.ts'/gu;

/** The local names `SKIP_REPORT` is imported under from the runner's skip-report.ts. */
function importedConstant(code: string): string[] {
	return [...code.matchAll(SKIP_REPORT_IMPORT)].flatMap(([, names]) =>
		(names ?? '').split(',').flatMap((part) => {
			const match = /^\s*SKIP_REPORT(?:\s+as\s+(\w+))?\s*$/u.exec(part);
			return match ? [match[1] ?? 'SKIP_REPORT'] : [];
		}),
	);
}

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
		if (/\bdelete\s+(?:[\w$]+\s*\??\.\s*)*$/u.test(before) || /^\s*=(?!=)/u.test(after))
			continue;
		return true;
	}
	return false;
}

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
			// A template that opens with an expression opens with whatever that expression does.
			code += literal.content.startsWith('${}')
				? `(${literal.code})`
				: `${kept(literal.content)}${literal.code}`;
			afterKeywordParen = false;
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
	const keys = [...bindings(code, `${VARIABLE}'`), ...importedConstant(code)];
	return keys.some((name) => reads(code, indexedBy(name)));
}

/**
 * Whether what follows a bound marker, inside `opened` parentheses around it, leaves the first
 * argument opening with the marker: the end of a template's leading expression (`;`), a `+` that
 * concatenates, after at most `opened` of those parentheses close, or all of them closing and then
 * the argument ending. A property access, an index, a call or a comparison, inside the parentheses
 * or after them (`marker.length`, `(marker) === x`), makes the argument something else.
 */
function markerOpensArgument(rest: string, opened: number): boolean {
	const concatenates = new RegExp(`^(?:\\s*\\)){0,${String(opened)}}\\s*\\+(?![+=])`, 'u');
	const ends = new RegExp(`^(?:\\s*\\)){${String(opened)}}\\s*[,);]`, 'u');
	return /^\s*;/u.test(rest) || concatenates.test(rest) || ends.test(rest);
}

/** Whether `code` passes a skip marker, as a literal or a name bound to one, first to `console`. */
function printsSkip(code: string): boolean {
	if (SKIP_PRINT.test(code)) return true;
	return bindings(code, '\\[SKIP\\] ').some((name) => {
		const call = new RegExp(
			`\\bconsole\\s*\\.\\s*\\w+\\s*\\(\\s*((?:\\(\\s*)*)${name}\\b`,
			'gu',
		);
		return [...code.matchAll(call)].some((match) => {
			const opened = (match[1] ?? '').split('(').length - 1;
			return markerOpensArgument(code.slice(match.index + match[0].length), opened);
		});
	});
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
		if (printsSkip(code)) return relative(base, file).split('\\').join('/');
		for (const match of code.matchAll(RELATIVE_IMPORT)) {
			const next = join(dirname(file), match[1] as string);
			if (!relative(base, next).startsWith('..')) queue.push(next);
		}
	}
	return null;
}
