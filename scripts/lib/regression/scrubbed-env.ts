const PASSED_ON = [
	'HOME',
	'PATH',
	'PATHEXT',
	'SystemRoot',
	'TEMP',
	'TMP',
	'USERNAME',
	'USERPROFILE',
];

/** The environment a test's own child gets: enough to run, nothing else of the developer's. */
export function scrubbedEnv(): Record<string, string> {
	const env: Record<string, string> = {};
	for (const name of PASSED_ON) {
		const value = process.env[name];
		if (value !== undefined) env[name] = value;
	}
	return env;
}
