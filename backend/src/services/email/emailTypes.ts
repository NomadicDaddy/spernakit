interface SendEmailInput {
	html?: string;
	subject: string;
	text?: string;
	to: string;
}

type SendEmailResult =
	| { reason: 'not_configured' | 'send_failed'; success: false }
	| { reason: 'sent'; success: true };

export type { SendEmailInput, SendEmailResult };
