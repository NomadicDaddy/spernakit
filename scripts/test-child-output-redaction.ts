#!/usr/bin/env bun
import { resolve } from 'node:path';

import {
	collectConfiguredSecrets,
	redactText,
	SecretScrubber,
} from './lib/process/secret-scrubber.ts';

const secret = 'line-one\nline-two/token=value';
const escaped = JSON.stringify(secret).slice(1, -1);
const scrubber = new SecretScrubber([secret, escaped]);
const chunks = [
	'password=hunter2\nAuthorization: Bea',
	'rer abc.def.ghi\nexact=line-one\nli',
	'ne-two/token=value\nescaped=line-one\\nline-two/token=value\n',
];
const output =
	chunks.map((chunk) => scrubber.push(Buffer.from(chunk))).join('') + scrubber.finish();
const failures: string[] = [];

for (const leaked of ['hunter2', 'abc.def.ghi', secret, escaped]) {
	if (output.includes(leaked)) failures.push(`output retained ${JSON.stringify(leaked)}`);
}
if ((output.match(/\[REDACTED\]/g) ?? []).length < 4) {
	failures.push(`expected all secret shapes to be redacted: ${JSON.stringify(output)}`);
}
const assignment = redactText('token = split-token-value', []);
if (assignment.includes('split-token-value')) failures.push('token assignment was not redacted');

const early = new SecretScrubber([secret, 'x'.repeat(64)]);
const push = (text: string): string => early.push(Buffer.from(text));
if (push('No database\nretr') !== 'No database\n') failures.push('a complete line was held back');
if (push('y\nkey line-one\nline-two/tok') !== 'retry\n')
	failures.push('half a secret was given out');
if (push('en=value') !== '') failures.push('a secret was cut at its line break');
if (push('\nkey line-one\nother\n') !== 'key [REDACTED]\nkey line-one\nother\n') {
	failures.push('a complete secret, or the text after it, was held back');
}

if (push('Missing password\n') !== 'Missing password\n') failures.push('a message was held back');

// A made-up value on a line of its own, which only the words before it give away.
for (const text of [
	'password:\nmade-up-value\nnext\n',
	'password:\n\n \t\n\nmade-up-value\nnext\n',
	'token =\r\nmade-up-value\r\nnext\r\n',
	'first\nAuthorization: Bearer\nmade-up-value\nnext\n',
	'password:\nbearer\nmade-up-value\nnext\n',
	'api_key:\nline-one\nline-two/token=value\nnext\n',
]) {
	const whole = redactText(text, [secret]);
	if (whole.includes('made-up-value')) failures.push(`control: ${JSON.stringify(whole)}`);
	for (let cut = 0; cut <= text.length; cut++) {
		const cutScrubber = new SecretScrubber([secret]);
		const pieces = [text.slice(0, cut), ...text.slice(cut)];
		const seen = pieces.map((piece) => cutScrubber.push(Buffer.from(piece))).join('');
		if (seen + cutScrubber.finish() !== whole) {
			failures.push(
				`cut at ${String(cut)}, ${JSON.stringify(text)} is not redacted as a whole`,
			);
		}
	}
}

const encryptionKey = 'e'.repeat(64);
const backupEncryptionKey = 'b'.repeat(64);
const collected = collectConfiguredSecrets(resolve(import.meta.dir, '..'), {
	security: { backupEncryptionKey, encryptionKey },
});
if (!collected.includes(encryptionKey)) failures.push('encryptionKey was not collected');
if (!collected.includes(backupEncryptionKey)) {
	failures.push('backupEncryptionKey was not collected');
}

if (failures.length > 0) {
	console.error('[FAIL] child-output-redaction');
	for (const failure of failures) console.error(` - ${failure}`);
	process.exit(1);
}
console.log(
	'[OK] chunked, multiline, next-line, escaped, bearer, assignment, and encryption-key secrets are redacted',
);
