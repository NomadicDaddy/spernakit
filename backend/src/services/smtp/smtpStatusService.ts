import { Type } from '../../config/configSchemaHelpers.ts';
import { parseSettingsJson } from '../../utils/validation.ts';
import { getByKeyRaw, update } from '../settingsService.ts';
import { getSmtpConfig, isSmtpReady } from './smtpConfigService.ts';

const SmtpTestResultSchema = Type.Object({
	sentAt: Type.Optional(Type.String()),
	success: Type.Optional(Type.Boolean()),
});

interface EmailStatus {
	canSend: boolean;
	configured: boolean;
	lastTestAt: null | string;
	lastTestSuccess: boolean;
}

interface SmtpTestResult {
	sentAt: string;
	success: boolean;
}

/**
 * Whether mail can be sent: the same question, asked of the same configuration, as a send asks.
 *
 * @returns True when a send would be tried
 */
async function isSmtpConfigured(): Promise<boolean> {
	return isSmtpReady(await getSmtpConfig());
}

async function getEmailStatus(): Promise<EmailStatus> {
	const configured = await isSmtpConfigured();
	let lastTestAt = null;
	let lastTestSuccess = false;

	const lastTestSetting = getByKeyRaw('smtp_last_test');
	if (lastTestSetting?.value) {
		const testResult = parseSettingsJson(
			lastTestSetting.value,
			SmtpTestResultSchema,
			{ sentAt: '', success: false },
			'SMTP test result',
		);
		lastTestAt = testResult.sentAt || null;
		lastTestSuccess = testResult.success;
	}

	return {
		canSend: configured,
		configured,
		lastTestAt,
		lastTestSuccess,
	};
}

function recordTestResult(success: boolean, userId: number): void {
	const testResult: SmtpTestResult = {
		sentAt: new Date().toISOString(),
		success,
	};

	update({
		description: 'SMTP test email result',
		key: 'smtp_last_test',
		updatedBy: userId,
		value: JSON.stringify(testResult),
	});
}

export { getEmailStatus, isSmtpConfigured, recordTestResult };
