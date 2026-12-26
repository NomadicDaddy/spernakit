/** What closeBounded reports, over a stand-in for the browser and its process. */
import type { Browser } from 'puppeteer';

import { strict as assert } from 'node:assert';
import { EventEmitter } from 'node:events';

import { closeBounded } from './browser.ts';

const DEADLINES = { closeMs: 50, killMs: 50 };

class FakeChrome extends EventEmitter {
	exitCode: null | number = null;
	kills = 0;
	readonly pid = 4242;
	signalCode: null | string = null;
	private readonly diesWhenKilled: boolean;

	constructor(diesWhenKilled: boolean) {
		super();
		this.diesWhenKilled = diesWhenKilled;
	}

	kill(): boolean {
		this.kills += 1;
		if (this.diesWhenKilled) setTimeout(() => this.emit('exit'), 5);
		return true;
	}
}

/** The error closeBounded raises, or null when it doesn't. */
async function failureOf(close: () => Promise<void>, chrome: FakeChrome | null) {
	const browser = { close, process: () => chrome } as unknown as Browser;
	try {
		await closeBounded(browser, DEADLINES);
		return null;
	} catch (err) {
		return err as Error;
	}
}

const never = (): Promise<void> => new Promise(() => {});

export async function checkBrowserClose(): Promise<void> {
	const closed = new FakeChrome(true);
	assert.equal(await failureOf(async () => {}, closed), null, 'a browser that closes is fine');
	assert.equal(closed.kills, 0, 'and is not killed');

	const refusal = new Error('Protocol error: Target closed');
	const refuse = (): Promise<void> => Promise.reject(refusal);
	const absent = new FakeChrome(true);
	absent.exitCode = 0;
	const rejected = await failureOf(refuse, absent);
	assert.equal(rejected?.cause, refusal, "the close's own error is the cause");
	assert.match(rejected?.message ?? '', /close failed \(Protocol error.*4242 had already exited/);
	assert.doesNotMatch(rejected?.message ?? '', /killed|SIGKILL/, 'no kill is reported');
	assert.equal(absent.kills, 0, 'a process that has exited is not killed');

	const slow = new FakeChrome(true);
	const late = await failureOf(never, slow);
	assert.match(late?.message ?? '', /did not close within 50 ms; killed browser process 4242/);
	assert.equal(late?.cause, undefined, 'a deadline has no cause');
	assert.equal(slow.kills, 1, 'a browser that hangs is killed once');

	const stuck = await failureOf(never, new FakeChrome(false));
	assert.match(stuck?.message ?? '', /4242 did not exit after SIGKILL/);
	assert.match((await failureOf(never, null))?.message ?? '', /no process to kill/);
}
