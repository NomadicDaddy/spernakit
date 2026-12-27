import type { Transporter } from 'nodemailer';

import nodemailer from 'nodemailer';

import type { SendEmailInput, SendEmailResult } from './emailTypes.ts';

import { logger } from '../../utils/logger.ts';
import { getSmtpConfig, isSmtpReady } from '../smtpService.ts';

let cachedTransporter: null | Transporter = null;
let cachedConfigKey = '';

/**
 * What a failed send may log. The server's reply, which the error's message repeats, often quotes
 * the recipient's address, so once there is a reply only its codes are logged.
 *
 * @param err - What the transport threw
 * @returns The error's codes, and its message when no reply came
 */
function loggableFailure(err: unknown): Record<string, unknown> {
	if (!(err instanceof Error)) return { message: String(err) };
	const { code, command, response, responseCode } = err as {
		code?: string;
		command?: string;
		response?: string;
		responseCode?: number;
	} & Error;
	return { code, command, responseCode, ...(response ? {} : { message: err.message }) };
}

/** A mail server that says nothing must not hold a send; nodemailer's own limits reach 10 minutes. */
const TIME_LIMITS = {
	connectionTimeout: 10_000,
	dnsTimeout: 10_000,
	greetingTimeout: 10_000,
	socketTimeout: 30_000,
};

/**
 * Send an email using configured SMTP settings.
 * Returns a typed result indicating whether the email was sent, SMTP was not configured, or sending failed.
 *
 * @param input - Email recipient, subject, and body (html/text)
 * @returns SendEmailResult with success status and reason
 */
async function sendEmail(input: SendEmailInput): Promise<SendEmailResult> {
	try {
		// Config load lives inside the try so a DB hiccup is handled like any send failure
		const smtpConfig = await getSmtpConfig();
		if (!isSmtpReady(smtpConfig)) {
			logger.warn('SMTP is not configured. Email not sent.');
			return { reason: 'not_configured', success: false };
		}

		const configKey = `${smtpConfig.host}:${smtpConfig.port}:${smtpConfig.user}:${smtpConfig.secure}`;
		if (!cachedTransporter || configKey !== cachedConfigKey) {
			// Loopback and private relays are allowed on purpose: only a SYSOP sets the SMTP server.
			cachedTransporter = nodemailer.createTransport({
				auth: { pass: smtpConfig.password, user: smtpConfig.user },
				...TIME_LIMITS,
				host: smtpConfig.host,
				pool: true,
				port: smtpConfig.port,
				secure: smtpConfig.secure,
			});
			cachedConfigKey = configKey;
		}

		await cachedTransporter.sendMail({
			from: { address: smtpConfig.fromAddress, name: smtpConfig.fromName },
			...(input.html === undefined ? {} : { html: input.html }),
			subject: input.subject,
			...(input.text === undefined ? {} : { text: input.text }),
			to: input.to,
		});
		logger.info({ subject: input.subject }, 'Email sent successfully');
		return { reason: 'sent', success: true };
	} catch (err) {
		logger.error(loggableFailure(err), 'Failed to send email');
		cachedTransporter = null;
		cachedConfigKey = '';
		return { reason: 'send_failed', success: false };
	}
}

export { sendEmail };
