import type { AlertData } from '../notification/alertWebhook.ts';

import { getConfig } from '../../config/configLoader.ts';
import { isReminderDue, sendAlertWithRetry } from '../notificationService.ts';

type AlertSeverity = AlertData['severity'];

interface Delivery {
	at: Date;
	severity: AlertSeverity;
	/** Whether the alert's own row holds this delivery */
	stored: boolean;
}

/**
 * The last delivered alert of each failing check, at most one entry per check type. The alert rows
 * hold this normally. This copy keeps the cooldown while the rows cannot be read or written, and is
 * lost on a restart.
 */
const lastDeliveries = new Map<string, Delivery>();

/** Sends without a row that are still running, as `checkType:severity` */
const unstoredSendsInFlight = new Set<string>();

/**
 * Whether a delivery at one severity already told of the other: a critical one covers both.
 *
 * @param delivered - The severity last delivered
 * @param severity - The severity about to be sent
 * @returns True when the delivery covers it
 */
function covers(delivered: AlertSeverity, severity: AlertSeverity): boolean {
	return delivered === severity || delivered === 'critical';
}

/**
 * Remember that at least one channel just delivered an alert for this check. It counts as unstored
 * until markDeliveryStored.
 *
 * @param checkType - The health check type
 * @param severity - The delivered alert's severity
 */
function rememberDelivery(checkType: string, severity: AlertSeverity): void {
	lastDeliveries.set(checkType, { at: new Date(), severity, stored: false });
}

/**
 * Note that the check's alert row now holds its last delivery.
 *
 * @param checkType - The health check type
 */
function markDeliveryStored(checkType: string): void {
	const last = lastDeliveries.get(checkType);
	if (last) last.stored = true;
}

/**
 * Forget the check's last delivery once it is healthy, so a later failure is sent at once.
 *
 * @param checkType - The health check type
 */
function forgetDelivery(checkType: string): void {
	lastDeliveries.delete(checkType);
}

/**
 * When this condition was last delivered, if its row does not hold that.
 *
 * @param checkType - The health check type
 * @param severity - The severity about to be sent
 * @returns The delivery time, or null when the row can be trusted
 */
function unstoredDeliveryAt(checkType: string, severity: AlertSeverity): Date | null {
	const last = lastDeliveries.get(checkType);
	return last && !last.stored && covers(last.severity, severity) ? last.at : null;
}

/**
 * Send an alert that could not be stored, by email and webhook, at most once per cooldown. The
 * in-app channel is left out because it writes to the same database.
 *
 * @param alert - What to send; the id is 0, as for any alert without a row
 */
async function sendUnstoredAlert(alert: Omit<AlertData, 'createdAt' | 'id'>): Promise<void> {
	const { checkType, severity } = alert;
	const key = `${checkType}:${severity}`;
	if (unstoredSendsInFlight.has(key)) return;
	const last = lastDeliveries.get(checkType);
	const deliveredAt = last && covers(last.severity, severity) ? last.at : null;
	if (!isReminderDue(deliveredAt, getConfig().alerting.cooldownMinutes)) return;

	unstoredSendsInFlight.add(key);
	const results = await sendAlertWithRetry(
		{ ...alert, createdAt: new Date(), id: 0 },
		{ skipChannels: ['in-app'] },
	);
	if (results.some((result) => result.success)) rememberDelivery(checkType, severity);
	unstoredSendsInFlight.delete(key);
}

export {
	forgetDelivery,
	markDeliveryStored,
	rememberDelivery,
	sendUnstoredAlert,
	unstoredDeliveryAt,
};
