/**
 * Runs start, dev, dev:quick and stop as they are, in small checkouts of their own, used by
 * test-wait-for-port.ts. Each checkout holds the real launchers and two servers of a few lines, and
 * each case has two ports to itself, so all of them run side by side.
 */
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { killProcess } from './kill.ts';
import { Checkout, MADE_UP_KEY, type Ports, SERVICES } from './launcher-checkout.ts';
import { isProcessAlive } from './pid-files.ts';
import { isPortFree } from './port-holder.ts';

export interface LauncherContext {
	assert: (condition: boolean, message: string) => void;
	/** The checkout whose launchers are tested. */
	repoRoot: string;
}

const READY_MS = 30_000;

interface Case extends LauncherContext {
	/** Makes another checkout with the same ports. */
	createOther: () => Checkout;
	first: Checkout;
	ports: Ports;
}

async function until(condition: () => boolean): Promise<boolean> {
	const deadline = Date.now() + READY_MS;
	while (!condition() && Date.now() < deadline) await Bun.sleep(100);
	return condition();
}

async function arePortsFree(ports: Ports): Promise<boolean> {
	return (await isPortFree(ports.backend, 3_000)) && isPortFree(ports.frontend, 3_000);
}

async function checkSecondCheckout({ assert, createOther, first, ports }: Case): Promise<void> {
	const started = await first.run('start');
	assert(started.code === 0, `start must work on free ports: ${started.output}`);
	const server = await first.answer('backend');
	assert(
		/^\d+$/.test(first.read('backend.pid')),
		'the PID file must hold only the number, which aidd reads',
	);
	assert(
		first.read('backend.listener.pid').startsWith(`${String(server)} `),
		'the process that listens must be recorded',
	);

	const refused = ['start', 'dev', 'dev:quick', 'stop'].map(async (script) => {
		const second = createOther();
		const { code, output } = await second.run(script);
		assert(code !== 0, `${script} in a second checkout must fail`);
		assert(
			output.includes(`(PID ${String(server)})`) && output.includes('server.backendPort'),
			`${script} must name the program and the setting: ${output}`,
		);
		assert(!existsSync(second.file('backend.pid')), `${script} must start nothing`);
	});
	await Promise.all(refused);
	assert((await first.answer('backend')) === server, 'the first checkout must keep its backend');
	assert((await first.answer('frontend')) !== null, 'the first checkout must keep its frontend');

	const again = await first.run('start');
	assert(
		again.code === 0 && (await first.answer('backend')) !== server,
		`start must replace its own servers: ${again.output}`,
	);
	const stopped = await first.run('stop');
	assert(
		stopped.code === 0 && (await arePortsFree(ports)),
		`stop must end both servers: ${stopped.output}`,
	);
	assert(!existsSync(first.file('backend.listener.pid')), 'stop must remove its records');
}

/** The process that start launched is gone, and only the server behind it is left. */
async function checkServerLeftAlone({ assert, first, ports }: Case): Promise<void> {
	await first.run('start');
	const server = await first.answer('backend');
	const launched = Number(first.read('backend.pid'));
	assert(server !== null && server !== launched, 'control: the server is a process of its own');
	process.kill(launched, 'SIGKILL');
	await until(() => !isProcessAlive(launched));
	assert((await first.answer('backend')) === server, 'control: the server outlives it');
	const { code, output } = await first.run('stop');
	assert(
		code === 0 && (await arePortsFree(ports)),
		`stop must end the server that is left: ${output}`,
	);
}

/** A server from before the update: a PID file, and nothing that says when it started. */
async function checkFirstStartAfterUpdate({ assert, first }: Case): Promise<void> {
	await first.run('start');
	const server = await first.answer('backend');
	for (const file of ['backend.start.pid', 'backend.listener.pid'])
		rmSync(first.file(file), { force: true });
	const { code, output } = await first.run('start');
	assert(code !== 0, 'start must refuse a port whose server it has no record of');
	assert((await first.answer('backend')) === server, 'it must not end that server on a guess');
	assert(
		output.includes('before an update'),
		`it must say where the server may come from: ${output}`,
	);
}

async function checkQuick({ assert, first, ports }: Case): Promise<void> {
	const quick = first.launch('dev:quick');
	try {
		const recorded = SERVICES.map((service) => first.file(`${service}.listener.pid`));
		assert(await until(() => recorded.every(existsSync)), 'dev:quick must record both servers');
		assert(!existsSync(first.file('backend.log')), 'dev:quick must write no log file');
		const { code, output } = await first.run('stop');
		assert(
			code === 0 && (await arePortsFree(ports)),
			`stop must end what dev:quick started: ${output}`,
		);
		// Windows has no polite stop for these programs.
		if (process.platform !== 'win32')
			for (const service of SERVICES)
				assert(
					existsSync(path.join(first.root, `${service}.asked`)),
					`the ${service} must be asked to stop, not only ended by force: ${output}`,
				);
	} finally {
		killProcess(quick.pid, 'dev:quick');
		await quick.exited;
	}
}

/** A server whose process ends at its start: the reason is shown, and the launch fails as a whole. */
async function checkFailedStart({ assert, first, ports }: Case): Promise<void> {
	for (const file of ['broken-frontend', 'ending'])
		writeFileSync(path.join(first.root, file), '');
	for (const script of ['dev', 'dev:quick']) {
		const { code, output } = await first.run(script);
		assert(code !== 0, `${script} must fail when a server ends at its start`);
		assert(output.includes('No frontend today'), `${script} must show the reason: ${output}`);
		assert(!output.includes(MADE_UP_KEY), `${script} must keep the secret out of it`);
		assert(await arePortsFree(ports), `${script} must leave no server behind`);
	}
}

/** The backend's process stays and waits for a fix, so its short message has to appear meanwhile. */
async function checkWaitingStart({ assert, first }: Case): Promise<void> {
	writeFileSync(path.join(first.root, 'broken-backend'), '');
	const quick = first.launch('dev:quick');
	let output = '';
	const read = async (stream: ReadableStream<Uint8Array>): Promise<void> => {
		const decoder = new TextDecoder();
		for await (const chunk of stream) output += decoder.decode(chunk, { stream: true });
	};
	const isRead = Promise.all([read(quick.stdout), read(quick.stderr)]);
	try {
		assert(
			await until(() => output.includes('No backend today')),
			`dev:quick must show why the backend waits: ${output}`,
		);
		assert(quick.exitCode === null, 'dev:quick must wait for the fix');
		assert(!output.includes(MADE_UP_KEY), 'dev:quick must keep the secret out of it');
	} finally {
		await first.run('stop');
		killProcess(quick.pid, 'dev:quick');
		await Promise.all([isRead, quick.exited]);
	}
}

/** A server that ignores the polite stop must not outlive the process launched for it. */
async function checkStubbornServer({ assert, first, ports }: Case): Promise<void> {
	writeFileSync(path.join(first.root, 'stubborn'), '');
	await first.run('start');
	const server = await first.answer('backend');
	assert(server !== null, 'control: the stubborn server runs');
	const { code, output } = await first.run('stop');
	assert(code === 0 && (await arePortsFree(ports)), `stop must end it all the same: ${output}`);
}

/** Two free ports for each case, all held at once so that no two cases get the same one. */
async function reservePorts(count: number): Promise<Ports[]> {
	const servers = Array.from({ length: count * 2 }, () => net.createServer());
	const ports = await Promise.all(
		servers.map(
			(server) =>
				new Promise<number>((resolve) => {
					server.listen(0, '127.0.0.1', () =>
						resolve((server.address() as net.AddressInfo).port),
					);
				}),
		),
	);
	await Promise.all(servers.map((server) => new Promise((resolve) => server.close(resolve))));
	return Array.from({ length: count }, (_, index) => ({
		backend: ports[index * 2] ?? 0,
		frontend: ports[index * 2 + 1] ?? 0,
	}));
}

export async function checkLaunchers(context: LauncherContext): Promise<void> {
	const cases = [
		checkSecondCheckout,
		checkServerLeftAlone,
		checkFirstStartAfterUpdate,
		checkQuick,
		checkFailedStart,
		checkWaitingStart,
		// Windows has no polite stop for these programs.
		...(process.platform === 'win32' ? [] : [checkStubbornServer]),
	];
	const allPorts = await reservePorts(cases.length);
	// Settled, not all: a case that throws must not cut off the clean-up of the others.
	const outcomes = await Promise.allSettled(
		cases.map(async (check, index) => {
			const ports = allPorts[index] ?? { backend: 0, frontend: 0 };
			const checkouts: Checkout[] = [];
			const createOther = (): Checkout => {
				const folder = mkdtempSync(path.join(tmpdir(), 'spernakit-launch-'));
				const checkout = new Checkout(folder, context.repoRoot, ports);
				checkouts.push(checkout);
				return checkout;
			};
			try {
				await check({ ...context, createOther, first: createOther(), ports });
			} finally {
				for (const checkout of checkouts) await checkout.cleanUp();
			}
		}),
	);
	for (const [index, outcome] of outcomes.entries()) {
		const name = cases[index]?.name ?? '';
		if (outcome.status === 'rejected')
			context.assert(false, `${name}: ${String(outcome.reason)}`);
	}
}
