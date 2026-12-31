import type { Page } from 'puppeteer';

interface Answer {
	data: unknown;
	status: number;
}

/** Ask the API from the page, as the signed-in user in the seeded workspace. */
export function ask(page: Page, method: string, path: string, body?: object): Promise<Answer> {
	return page.evaluate(
		async (how: string, where: string, sent: null | string) => {
			const me = await fetch('/api/v1/auth/me');
			const response = await fetch(`/api/v1${where}`, {
				body: sent,
				headers: {
					'Content-Type': 'application/json',
					'X-CSRF-Token': me.headers.get('X-CSRF-Token') ?? '',
					'X-Workspace-ID': '1',
				},
				method: how,
			});
			const answer = (await response.json()) as { data?: unknown };
			return { data: answer.data ?? null, status: response.status };
		},
		method,
		path,
		body === undefined ? null : JSON.stringify(body),
	);
}
