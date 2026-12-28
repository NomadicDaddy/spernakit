#!/usr/bin/env bun
/**
 * Gate: a notification broadcast reaches its whole audience or nobody
 * (`.aidd/features/notification-crud-api`).
 *
 * Batches used to commit one by one, each telling open sessions at once. When a later batch failed,
 * the request failed with the first 100 people already notified, and a retry notified them twice.
 *
 * Runs the real service on a throwaway database with an audience larger than one batch:
 * 1. A trigger refuses one row of the last batch: the call throws, no row is kept, no session told.
 * 2. Without it, everybody gets one row and each open session is told once, about its own row.
 * 3. A role filter reaches only that role, and the count returned is the number of rows stored.
 * 4. A health alert reaches every administrator, the SYSOP included, and nobody below.
 * 5. Marking a notification as read twice succeeds twice and keeps the first time; somebody
 *    else's is refused.
 */
import { resolve } from 'node:path';

import type { UserRole } from '../backend/src/types/roles.ts';

import { getConfig, initializeConfig } from '../backend/src/config/configLoader.ts';
import { eq, getDb } from '../backend/src/db/index.ts';
import { notifications } from '../backend/src/db/schema/notifications.ts';
import { users } from '../backend/src/db/schema/users.ts';
import { sendInAppAlert } from '../backend/src/services/notification/alertInAppNotification.ts';
import { broadcast } from '../backend/src/services/notification/notificationBroadcastService.ts';
import { markAsRead } from '../backend/src/services/notification/notificationMutations.ts';
import {
	cleanupConnection,
	registerConnection,
} from '../backend/src/services/websocket/wsConnections.ts';
import { startTempDatabase } from './lib/temp-db-app.ts';

/** Two full batches of 100 and one of a single row. */
const AUDIENCE = 201;
const ADMINS = 3;
const MESSAGE = { message: 'Back at noon', title: 'Maintenance', type: 'info' } as const;

const failures: string[] = [];
function assert(condition: boolean, message: string): void {
	if (!condition) failures.push(message);
}

interface Pushed {
	data: { id: number };
	type: string;
}

const stored = () => getDb().select().from(notifications).all();

/** Connect a fake session for a user and return what it is sent. */
function connect(id: number, role: UserRole): Pushed[] {
	const pushed: Pushed[] = [];
	registerConnection(`user-${String(id)}`, {
		channels: new Set([`user:${String(id)}`]),
		clientIp: '127.0.0.1',
		close: () => {},
		send: (data) => void pushed.push(JSON.parse(data) as Pushed),
		user: { id, role },
	});
	return pushed;
}

/** 4. A health alert reaches the administrators and the SYSOP. */
function checkAlertAudience(): void {
	getDb().delete(notifications).run();
	const [sysop] = getDb()
		.insert(users)
		.values({ email: 'sysop@example.com', passwordHash: 'x', role: 'SYSOP', username: 'sysop' })
		.returning({ id: users.id })
		.all();
	getConfig().alerting.inApp.enabled = true;
	const sent = sendInAppAlert({
		checkType: 'disk',
		createdAt: new Date(),
		id: 1,
		message: '3% of the data disk is free',
		severity: 'critical',
	});
	const reached = stored().map((row) => row.userId);
	assert(sent.success, `4: the alert is sent, got ${String(sent.error)}`);
	assert(
		reached.length === ADMINS + 1 && reached.includes(sysop?.id ?? 0),
		`4: the admins and the SYSOP are reached, got ${reached.join(',')}`,
	);
}

/** 5. Marking as read again changes nothing and is no error. */
function checkMarkAsRead(): void {
	const [row] = stored();
	if (!row) throw new Error('no notification to mark as read');
	const readAt = () =>
		stored()
			.find(({ id }) => id === row.id)
			?.readAt?.getTime();
	assert(!markAsRead(row.id, row.userId + 1), "5: somebody else's notification is refused");
	assert(readAt() === undefined, '5: and stays unread');
	assert(markAsRead(row.id, row.userId), '5: the first call succeeds');
	const longAgo = new Date('2026-01-01T00:00:00Z');
	getDb()
		.update(notifications)
		.set({ readAt: longAgo })
		.where(eq(notifications.id, row.id))
		.run();
	assert(markAsRead(row.id, row.userId), '5: a second call succeeds too');
	assert(readAt() === longAgo.getTime(), '5: the second call keeps the time it was first read');
}

initializeConfig();
const database = startTempDatabase(resolve(import.meta.dir, '..'), 'spernakit-broadcast-');
try {
	const people = getDb()
		.insert(users)
		.values(
			Array.from({ length: AUDIENCE }, (_, index) => ({
				email: `person${String(index)}@example.com`,
				passwordHash: 'x',
				role: index < ADMINS ? ('ADMIN' as const) : ('VIEWER' as const),
				username: `person${String(index)}`,
			})),
		)
		.returning({ id: users.id, role: users.role })
		.all();
	const first = people[0];
	const last = people.at(-1);
	if (!first || !last) throw new Error('no audience was created');
	const sessions = [first, last].map(({ id, role }) => ({ id, pushed: connect(id, role) }));

	getDb().run(
		`CREATE TRIGGER refuse_last BEFORE INSERT ON notifications WHEN NEW.user_id = ${String(last.id)} ` +
			`BEGIN SELECT RAISE(ABORT, 'disk full'); END`,
	);
	let refused = false;
	try {
		broadcast(MESSAGE);
	} catch {
		refused = true;
	}
	assert(refused, '1: a refused batch fails the broadcast');
	assert(stored().length === 0, `1: no row is kept, got ${String(stored().length)}`);
	assert(
		sessions.every(({ pushed }) => pushed.length === 0),
		'1: no session hears of a broadcast that failed',
	);
	getDb().run('DROP TRIGGER refuse_last');

	const count = broadcast(MESSAGE);
	const rows = stored();
	assert(
		count === AUDIENCE && new Set(rows.map((row) => row.userId)).size === AUDIENCE,
		`2: everybody gets a row, got a count of ${String(count)} and ${String(rows.length)} rows`,
	);
	assert(rows.length === AUDIENCE, '2: nobody gets two');
	for (const { id, pushed } of sessions) {
		const own = rows.find((row) => row.userId === id);
		assert(
			pushed.length === 1 &&
				pushed[0]?.type === 'notification' &&
				pushed[0].data.id === own?.id,
			`2: user ${String(id)} is told once, about their own row, got ${JSON.stringify(pushed)}`,
		);
	}

	getDb().delete(notifications).run();
	const admins = broadcast({ ...MESSAGE, roleFilter: 'ADMIN' });
	const reached = stored().map((row) => row.userId);
	const roles = getDb().select().from(users).where(eq(users.role, 'ADMIN')).all();
	assert(
		admins === ADMINS &&
			reached.length === ADMINS &&
			roles.every((user) => reached.includes(user.id)),
		`3: only the admins are reached, got ${String(admins)} for ${reached.join(',')}`,
	);
	checkAlertAudience();
	checkMarkAsRead();
	for (const { id } of sessions) cleanupConnection(`user-${String(id)}`);
} finally {
	await database.dispose();
}

if (failures.length > 0) {
	console.error(`notification broadcast: ${String(failures.length)} failure(s)`);
	for (const failure of failures) console.error(`  - ${failure}`);
	process.exit(1);
}
console.log('[OK] a notification broadcast reaches its whole audience or nobody');
process.exit(0);
