/** Tasks whose registered name says something else than what they do. The name stays the API key. */
const TASK_LABELS: Record<string, string> = {
	'audit-log-archive': 'Audit log retention cleanup',
};

/** What a manual run does, for tasks where the name alone doesn't say it. */
const TASK_RUN_NOTES: Record<string, string> = {
	'audit-log-archive':
		'It deletes audit records older than the configured retention window and creates no archive.',
};

function taskLabel(name: string): string {
	return TASK_LABELS[name] ?? name;
}

function taskRunNote(name: string): string {
	return TASK_RUN_NOTES[name] ?? '';
}

export { taskLabel, taskRunNote };
