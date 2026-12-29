/** What loadPage does when the browser asks "Leave site?", over a stand-in for the page. */
import type { Page } from 'puppeteer';

import { strict as assert } from 'node:assert';
import { EventEmitter } from 'node:events';

import { loadPage } from './load-page.ts';

const LIMITS = { askingMs: 250, loadMs: 1000 };
const URL_OF_PAGE = 'http://127.0.0.1:1/settings/system-health';

/** A page whose first `asks` loads are held back by the browser's question. */
class FakePage extends EventEmitter {
	readonly answers: string[] = [];
	loads = 0;
	private readonly asks: number;
	private readonly failure: Error | null;
	private readonly kind: string;

	constructor(asks: number, failure: Error | null = null, kind = 'beforeunload') {
		super();
		this.asks = asks;
		this.failure = failure;
		this.kind = kind;
	}

	goto(): Promise<null> {
		this.loads += 1;
		if (this.failure) return Promise.reject(this.failure);
		if (this.loads > this.asks) return Promise.resolve(null);
		const answer = (word: string) => (): Promise<void> => {
			this.answers.push(word);
			return Promise.resolve();
		};
		this.emit('dialog', {
			accept: answer('leave'),
			dismiss: answer('stay'),
			message: () => 'Saved!',
			type: () => this.kind,
		});
		if (this.kind !== 'beforeunload') return Promise.resolve(null);
		return Promise.reject(new Error('net::ERR_ABORTED'));
	}
}

/** The error loadPage raises, or null when the page loaded. */
async function failureOf(page: FakePage): Promise<Error | null> {
	try {
		await loadPage(page as unknown as Page, URL_OF_PAGE, LIMITS);
		return null;
	} catch (err) {
		return err as Error;
	}
}

export async function checkLoadPage(): Promise<void> {
	const calm = new FakePage(0);
	assert.equal(await failureOf(calm), null, 'a page that asks nothing loads');
	assert.equal(calm.loads, 1, 'at the first try');

	const leaving = new FakePage(1);
	assert.equal(await failureOf(leaving), null, 'a page on its way out may ask once');
	assert.equal(leaving.loads, 2, 'and is loaded again');

	const unsaved = new FakePage(Number.POSITIVE_INFINITY);
	const asked = await failureOf(unsaved);
	assert.match(
		asked?.message ?? '',
		/goes on asking .* \/settings\/system-health/,
		'it is named',
	);
	assert.ok(unsaved.loads > 1, 'after more than one try');
	assert.deepEqual([...new Set(unsaved.answers)], ['stay'], 'and is never told to leave');

	const refusal = new Error('net::ERR_CONNECTION_REFUSED');
	const down = new FakePage(0, refusal);
	assert.equal(await failureOf(down), refusal, 'any other failure is passed on');
	assert.equal(down.loads, 1, 'without a second try');

	const alerting = new FakePage(1, null, 'alert');
	const surprise = await failureOf(alerting);
	assert.match(
		surprise?.message ?? '',
		/opened alert "Saved!"/,
		'another dialog fails by its text',
	);

	for (const page of [calm, leaving, unsaved, down, alerting]) {
		assert.equal(page.listenerCount('dialog'), 0, 'no listener stays on the page');
	}
}
