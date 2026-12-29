/**
 * Webhook delivery for health check alerts.
 *
 * Handles payload construction, HMAC signing, URL validation,
 * and HTTP request dispatching with timeout support.
 *
 * @module alertWebhook
 */

import { createHmac } from 'node:crypto';

import { getConfig } from '../../config/configLoader.ts';
import { logger } from '../../utils/logger.ts';
import { validateWebhookUrl, type WebhookValidationResult } from '../../utils/urlValidator.ts';

interface AlertData {
	checkType: string;
	createdAt: Date;
	id: number;
	message: string;
	severity: 'critical' | 'warn';
}

interface AlertNotificationResult {
	channel: 'email' | 'in-app' | 'webhook';
	error?: string;
	success: boolean;
}

interface WebhookPayload {
	alertId: number;
	application: string;
	checkType: string;
	environment: string;
	message: string;
	severity: 'critical' | 'warn';
	timestamp: string;
	url: string;
}

function buildWebhookPayload(
	alert: AlertData,
	appName: string,
	nodeEnv: string,
	frontendUrl: string,
): WebhookPayload {
	return {
		alertId: alert.id,
		application: appName,
		checkType: alert.checkType,
		environment: nodeEnv,
		message: alert.message,
		severity: alert.severity,
		timestamp: alert.createdAt.toISOString(),
		url: `${frontendUrl}/settings#system-health`,
	};
}

/**
 * The name TLS must verify the certificate against when the request is sent to a pinned IP.
 *
 * The request goes to the address that passed the SSRF check, not to the hostname, so that a
 * second DNS answer cannot redirect it. Left at that, the TLS layer was asked to verify the
 * certificate against the IP, which no public certificate names, and every HTTPS webhook to a
 * hostname failed. Naming the configured hostname here keeps the pin and verifies the right name.
 * @param configuredUrl - The webhook URL as configured
 * @param pinned - Whether the request is being sent to a resolved IP instead of the hostname
 * @returns The hostname to verify, or undefined when the URL is not HTTPS or was not rewritten
 */
function tlsServerName(configuredUrl: string, pinned: boolean): string | undefined {
	const parsed = new URL(configuredUrl);
	return pinned && parsed.protocol === 'https:' ? parsed.hostname : undefined;
}

/**
 * The part of a webhook URL that is safe to log: its host and port, without the userinfo, path or
 * query, any of which can carry the credential an incoming-webhook URL embeds.
 * @param url The configured webhook URL.
 * @returns The URL's host, or `[unparseable]` when it is not a valid URL.
 */
function webhookLogHost(url: string): string {
	try {
		return new URL(url).host;
	} catch {
		return '[unparseable]';
	}
}

/**
 * Why a request failed, in words of our own or the error's code. The message and the error itself
 * can hold the whole address, and a webhook's path is often its credential, so neither is passed on.
 * @param err - What the request threw
 * @returns The code when it is a plain word, `timed out`, or `request failed`
 */
function failureReason(err: unknown): string {
	if (!(err instanceof Error)) return 'request failed';
	if (err.name === 'AbortError' || err.name === 'TimeoutError') return 'timed out';
	const { code } = err as { code?: unknown } & Error;
	return typeof code === 'string' && /^\w+$/.test(code) ? code : 'request failed';
}

async function sendWebhookRequest(
	url: string,
	payload: object,
	headers: Record<string, string>,
	timeoutMs: number,
	serverName: string | undefined,
): Promise<{ error?: string; ok: boolean; status?: number }> {
	const controller = new AbortController();
	const timeout = setTimeout(() => controller.abort(), timeoutMs);
	try {
		const response = await fetch(url, {
			body: JSON.stringify(payload),
			headers,
			method: 'POST',
			redirect: 'manual',
			signal: controller.signal,
			...(serverName === undefined ? {} : { tls: { serverName } }),
		});
		clearTimeout(timeout);
		if (response.ok) return { ok: true, status: response.status };
		return {
			error: `HTTP ${response.status}`,
			ok: false,
			status: response.status,
		};
	} catch (err) {
		clearTimeout(timeout);
		return { error: failureReason(err), ok: false };
	}
}

/**
 * The URL a webhook alert may be sent to: only the validated, pinned one. With no resolvedUrl the
 * call fails rather than falling back to the configured string, which fetch would resolve again.
 * @param validation - The result of validateWebhookUrl.
 * @returns The URL to fetch, or the reason there is none.
 */
function pinnedTarget(validation: WebhookValidationResult): { error: string } | { url: string } {
	if (validation.error) return { error: validation.error };
	if (!validation.resolvedUrl) return { error: 'no validated URL to send to' };
	return { url: validation.resolvedUrl };
}

async function sendWebhookAlert(alert: AlertData): Promise<AlertNotificationResult> {
	const config = getConfig();
	const { alerting, app, server } = config;

	if (!alerting.webhook.enabled || !alerting.webhook.url) {
		return { channel: 'webhook', error: 'Webhook alerting not configured', success: false };
	}

	// Validate webhook URL against SSRF and get resolved URL to prevent DNS rebinding
	const validation = await validateWebhookUrl(alerting.webhook.url);
	const target = pinnedTarget(validation);
	if ('error' in target) {
		logger.error(
			{ alertId: alert.id, error: target.error, host: webhookLogHost(alerting.webhook.url) },
			'Alert webhook URL validation failed',
		);
		return {
			channel: 'webhook',
			error: `URL validation failed: ${target.error}`,
			success: false,
		};
	}

	const payload = buildWebhookPayload(alert, app.name, server.nodeEnv, server.frontendUrl);
	const headers: Record<string, string> = {
		'Content-Type': 'application/json',
		...alerting.webhook.headers,
	};

	// Use resolved URL (hostname replaced with IP) to prevent DNS rebinding TOCTOU.
	// Set Host header to original hostname for correct virtual host routing.
	if (validation.originalHost) {
		headers['Host'] = validation.originalHost;
	}

	if (alerting.webhook.secret) {
		const signature = createHmac('sha256', alerting.webhook.secret)
			.update(JSON.stringify(payload))
			.digest('hex');
		headers['X-Signature'] = signature;
	}

	const result = await sendWebhookRequest(
		target.url,
		payload,
		headers,
		alerting.webhook.timeoutMs,
		tlsServerName(alerting.webhook.url, validation.originalHost !== undefined),
	);

	if (result.ok) {
		logger.info(
			{ alertId: alert.id, channel: 'webhook', statusCode: result.status },
			'Alert webhook sent',
		);
		return { channel: 'webhook', success: true };
	}

	logger.error(
		{
			alertId: alert.id,
			channel: 'webhook',
			error: result.error,
			host: webhookLogHost(alerting.webhook.url),
			statusCode: result.status,
		},
		'Webhook failed',
	);
	return { channel: 'webhook', error: result.error ?? 'Unknown error', success: false };
}

export { failureReason, sendWebhookAlert, sendWebhookRequest, tlsServerName, webhookLogHost };
export type { AlertData, AlertNotificationResult };
