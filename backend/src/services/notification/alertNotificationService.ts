import type { AlertData, AlertNotificationResult } from './alertWebhook.ts';

import { getConfig } from '../../config/configLoader.ts';
import { sleep } from '../../utils/async.ts';
import { logger } from '../../utils/logger.ts';
import { sendEmailAlert } from './alertEmailNotification.ts';
import { sendInAppAlert } from './alertInAppNotification.ts';
import {
	type AlertChannel,
	logFinalFailure,
	logRetryScheduled,
	logRetrySuccess,
	recordAttemptResults,
} from './alertRetry.ts';
import { sendWebhookAlert } from './alertWebhook.ts';

/**
 * Send alert notifications through all configured channels.
 *
 * @param alert - The health check alert data
 * @param skipChannels - Channels to skip (already succeeded on a previous attempt)
 * @returns Array of results for each notification channel
 */
async function sendAlertNotifications(
	alert: AlertData,
	skipChannels?: Set<AlertChannel>,
): Promise<AlertNotificationResult[]> {
	// The caller decides when an alert is due (healthAlertCreationService: a new or escalated row
	// at once, a reminder once per cooldown from the open row), so every call here sends.
	const { alerting } = getConfig();

	// Dispatch enabled channels in parallel — failures in one channel don't affect others
	const channelPromises: Promise<AlertNotificationResult>[] = [];
	const channels: AlertChannel[] = [];
	if (alerting.email.enabled && !skipChannels?.has('email')) {
		channelPromises.push(sendEmailAlert(alert));
		channels.push('email');
	}
	if (alerting.webhook.enabled && !skipChannels?.has('webhook')) {
		channelPromises.push(sendWebhookAlert(alert));
		channels.push('webhook');
	}
	if (alerting.inApp.enabled && !skipChannels?.has('in-app')) {
		// It writes to the database at once, so a throw has to become this channel's failed result.
		channelPromises.push(Promise.resolve().then(() => sendInAppAlert(alert)));
		channels.push('in-app');
	}

	const settled = await Promise.allSettled(channelPromises);
	const results: AlertNotificationResult[] = settled.map((s, i) =>
		s.status === 'fulfilled'
			? s.value
			: { channel: channels[i] as AlertChannel, error: String(s.reason), success: false },
	);

	return results;
}

const MAX_RETRIES = 3;
const BASE_DELAY_MS = 1000;

/**
 * Send alert notifications with retry across channels.
 * Never throws: call sites fire-and-forget (`void sendAlertWithRetry(...)`), so an
 * escaped rejection would hit the fatal unhandledRejection handler in app.ts.
 * @param alert - Alert payload to deliver across configured channels.
 * @param options - Delivery options.
 * @param options.skipChannels - Channels to leave out.
 * @returns Per-channel delivery results (partial results on unexpected failure).
 */
async function sendAlertWithRetry(
	alert: AlertData,
	{ skipChannels = [] }: { skipChannels?: AlertChannel[] } = {},
): Promise<AlertNotificationResult[]> {
	const allResults = new Map<AlertChannel, AlertNotificationResult>();
	// Channels not to send to on the next attempt: those left out, then each that succeeds.
	const doneChannels = new Set<AlertChannel>(skipChannels);

	try {
		for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
			const results = await sendAlertNotifications(alert, doneChannels);
			const failed = recordAttemptResults(results, allResults, doneChannels);
			if (failed.length === 0) {
				logRetrySuccess(alert.id, attempt, MAX_RETRIES);
				return [...allResults.values()];
			}

			const failedChannelNames = failed.map((r) => r.channel);

			if (attempt < MAX_RETRIES) {
				const delayMs = BASE_DELAY_MS * attempt;
				logRetryScheduled(alert.id, attempt, MAX_RETRIES, failedChannelNames, delayMs);
				await sleep(delayMs);
			} else {
				logFinalFailure(alert.id, MAX_RETRIES, failedChannelNames);
			}
		}
	} catch (err) {
		logger.error({ alertId: alert.id, err }, 'Unexpected error during alert send with retry');
	}

	return [...allResults.values()];
}

export { sendAlertNotifications, sendAlertWithRetry };
