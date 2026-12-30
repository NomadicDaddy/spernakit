/**
 * The failing-database cases of scripts/test-alert-cooldown.ts: an unhealthy result still reaches an
 * external channel, once per cooldown, when health history or alert rows cannot be written or read.
 *
 * SQLite triggers make the real writes fail. The webhook channel is the external one, with fetch
 * replaced so nothing leaves this machine.
 */
import { getConfig } from '../../backend/src/config/configLoader.ts';
import { getDb } from '../../backend/src/db/index.ts';
import {
	invalidateHealthCache,
	runAndStoreChecks,
} from '../../backend/src/services/health/healthChecks.ts';
import { executeTask } from '../../backend/src/services/scheduler/schedulerExecutor.ts';
import { healthCheckExecutionTask } from '../../backend/src/services/scheduler/schedulerMetricsExecutor.ts';
import { registerTask } from '../../backend/src/services/scheduler/schedulerRegistry.ts';
import { logger } from '../../backend/src/utils/logger.ts';
import {
	ageOpenRow,
	deliveredAfter,
	onlyOpenIs,
	openDisk,
	resetDisk,
	runDisk,
	setAlertThreshold,
	setDisk,
} from './alert-test-disk.ts';

type Assert = (condition: boolean, message: string) => void;

const diskSends: { alertId: number; severity: string }[] = [];
const errors: string[] = [];

/** Longer than the 1 and 2 second waits between a failing channel's three attempts. */
const IN_APP_RETRIES_MS = 3300;

/** Disk alerts the webhook received from `run`, once its sends have settled. */
async function webhooksBy(run: () => void): Promise<number> {
	const before = diskSends.length;
	run();
	await Bun.sleep(300);
	return diskSends.length - before;
}

/** Make every `write` to `table` fail while `run` runs. */
async function whileFailing(
	write: 'INSERT' | 'UPDATE',
	table: string,
	run: () => Promise<void>,
): Promise<void> {
	getDb().run(
		`CREATE TRIGGER test_failure BEFORE ${write} ON ${table} BEGIN SELECT RAISE(ABORT, 'disk full'); END`,
	);
	try {
		await run();
	} finally {
		getDb().run('DROP TRIGGER test_failure');
	}
}

async function historyWriteFails(assert: Assert): Promise<void> {
	resetDisk();
	setDisk('degraded');
	await whileFailing('INSERT', 'health_check_logs', async () => {
		const sent = await webhooksBy(() => runDisk('degraded'));
		assert(sent === 1 && onlyOpenIs('warn'), 'K: a single check alerts without its history');
	});
	resetDisk();
	setDisk('degraded');
	invalidateHealthCache();
	await whileFailing('INSERT', 'health_check_logs', async () => {
		const sent = await webhooksBy(() => void runAndStoreChecks());
		assert(sent === 1 && onlyOpenIs('warn'), 'K: the scheduled run alerts without its history');
	});
	assert(
		errors.includes('Failed to store health check results'),
		'K: the failed history write is logged',
	);
}

async function alertWriteFails(assert: Assert): Promise<void> {
	resetDisk();
	setDisk('degraded');
	await whileFailing('INSERT', 'health_check_alerts', async () => {
		const together = await webhooksBy(() => {
			runDisk('degraded');
			runDisk('degraded');
		});
		const later = await webhooksBy(() => runDisk('degraded'));
		assert(
			together === 1 && later === 0,
			`L: one send per cooldown without a row (got ${together} then ${later})`,
		);
		assert(diskSends.at(-1)?.alertId === 0, 'L: an alert without a row has id 0');
		assert(openDisk().length === 0, 'L: no row was written');
		setDisk('unhealthy');
		const critical = await webhooksBy(() => runDisk('unhealthy'));
		assert(critical === 1, 'L: an escalation is sent at once without a row');
	});
	assert(
		errors.includes('Could not store the health alert; sending it without a row'),
		'L: the failed alert write is logged',
	);
	const recovered = await webhooksBy(() => runDisk('unhealthy'));
	assert(
		recovered === 0 && onlyOpenIs('critical') && openDisk()[0]?.notifiedAt instanceof Date,
		'L: once writes work the alert is stored with its delivery, not sent again',
	);
	ageOpenRow(61);
	assert(
		(await webhooksBy(() => runDisk('unhealthy'))) === 1,
		'L: the stored alert reminds as usual once the cooldown passes',
	);
}

async function deliveryWriteFails(assert: Assert): Promise<void> {
	resetDisk();
	setDisk('degraded');
	runDisk('degraded');
	await deliveredAfter(0);
	ageOpenRow(61);
	await whileFailing('UPDATE', 'health_check_alerts', async () => {
		const first = await webhooksBy(() => runDisk('degraded'));
		const later = await webhooksBy(() => runDisk('degraded'));
		assert(
			first === 1 && later === 0,
			`M: a reminder whose delivery cannot be stored is not repeated (got ${first} then ${later})`,
		);
	});
}

/** Every table a scheduled health check writes to. */
const WRITTEN_TABLES = [
	'health_check_alerts',
	'health_check_logs',
	'notifications',
	'scheduled_task_executions',
];

/** Make every insert and update a health check does fail while `run` runs, as a full disk does. */
async function whileDiskFull(run: () => Promise<void>): Promise<void> {
	const triggers = WRITTEN_TABLES.flatMap((table) =>
		(['INSERT', 'UPDATE'] as const).map((write) => ({
			name: `test_${table}_${write}`,
			table,
			write,
		})),
	);
	for (const { name, table, write } of triggers) {
		getDb().run(
			`CREATE TRIGGER ${name} BEFORE ${write} ON ${table} BEGIN SELECT RAISE(ABORT, 'disk full'); END`,
		);
	}
	try {
		await run();
	} finally {
		for (const { name } of triggers) getDb().run(`DROP TRIGGER ${name}`);
	}
}

/** Disk webhooks from one scheduled health check, once the failing in-app channel's retries end. */
async function webhooksFromSchedule(): Promise<number> {
	const before = diskSends.length;
	invalidateHealthCache();
	const { status } = await executeTask('healthCheck-storage-test');
	if (status !== 'completed') throw new Error(`the scheduled health check ${status}`);
	await Bun.sleep(IN_APP_RETRIES_MS);
	return diskSends.length - before;
}

/** The whole scheduled run on a full disk, with every default channel on. */
async function scheduledRunOnFullDisk(assert: Assert): Promise<void> {
	const { inApp } = getConfig().alerting;
	registerTask({
		cronExpression: '*/5 * * * *',
		description: 'A task of this test.',
		enabled: true,
		handler: healthCheckExecutionTask,
		name: 'healthCheck-storage-test',
		title: 'healthCheck-storage-test',
	});
	resetDisk();
	inApp.enabled = true;
	setDisk('degraded');
	await whileDiskFull(async () => {
		const first = await webhooksFromSchedule();
		const later = await webhooksFromSchedule();
		assert(
			first === 1 && later === 0,
			`O: a scheduled check alerts once on a full disk (got ${first} then ${later})`,
		);
	});
	await webhooksFromSchedule();
	assert(onlyOpenIs('warn'), 'O: the alert is stored once writes work');
	ageOpenRow(61);
	await whileDiskFull(async () => {
		const first = await webhooksFromSchedule();
		const later = await webhooksFromSchedule();
		assert(
			first === 1 && later === 0,
			`O: a stored alert's reminder is not repeated on a full disk (got ${first} then ${later})`,
		);
	});
	inApp.enabled = false;
}

/** Make every read and write of `table` fail while `run` runs. */
async function whileMissing(table: string, run: () => Promise<void>): Promise<void> {
	getDb().run(`ALTER TABLE ${table} RENAME TO ${table}_away`);
	try {
		await run();
	} finally {
		getDb().run(`ALTER TABLE ${table}_away RENAME TO ${table}`);
	}
}

async function readsFail(assert: Assert): Promise<void> {
	resetDisk();
	setDisk('degraded');
	await whileMissing('health_check_alerts', async () => {
		const sent = await webhooksBy(() => runDisk('degraded'));
		assert(sent === 1, 'N: an unreadable alert table does not stop the alert');
		resetDisk();
		setDisk('degraded');
		setAlertThreshold('unhealthy');
		const below = await webhooksBy(() => runDisk('degraded'));
		assert(below === 0, 'N: a result below alertThreshold is not sent without a row either');
	});
	setAlertThreshold('degraded');
	resetDisk();
	setDisk('degraded');
	await whileMissing('settings', async () => {
		const sent = await webhooksBy(() => runDisk('degraded'));
		assert(sent === 1, 'N: unreadable settings leave the last known thresholds and policy');
	});
}

/** Run every case with only the webhook channel on, its requests caught, and errors collected. */
export async function storageFailures(assert: Assert): Promise<void> {
	const { alerting } = getConfig();
	const realFetch = globalThis.fetch;
	const realError = logger.error;
	resetDisk();
	alerting.inApp.enabled = false;
	alerting.webhook.enabled = true;
	alerting.webhook.url = 'https://8.8.8.8/hook';
	globalThis.fetch = Object.assign(
		(_url: unknown, init?: RequestInit): Promise<Response> => {
			const payload = JSON.parse(String(init?.body)) as {
				alertId: number;
				checkType: string;
				severity: string;
			};
			if (payload.checkType === 'disk') diskSends.push(payload);
			return Promise.resolve(new Response('ok'));
		},
		{ preconnect: realFetch.preconnect },
	);
	logger.error = (...args: unknown[]) => void errors.push(String(args.at(-1)));
	try {
		const cases = [
			historyWriteFails,
			alertWriteFails,
			deliveryWriteFails,
			readsFail,
			scheduledRunOnFullDisk,
		];
		for (const run of cases) {
			await run(assert).catch((err: unknown) => assert(false, `${run.name} threw: ${err}`));
		}
	} finally {
		globalThis.fetch = realFetch;
		logger.error = realError;
		alerting.inApp.enabled = true;
		alerting.webhook.enabled = false;
	}
}
