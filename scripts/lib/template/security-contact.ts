/**
 * The one branded value a derived app must not keep: Spernakit's own security contact. With it,
 * the app's security.txt would send reports about the app to the template's maintainers.
 */
import path from 'node:path';

import { readLocalFile } from './repo.ts';
import { TEMPLATE_SECURITY_CONTACT } from './types.ts';

function readContact(content: null | string): unknown {
	try {
		const config = JSON.parse(content ?? '{}') as { app?: { securityContact?: unknown } };
		return config.app?.securityContact;
	} catch {
		return undefined;
	}
}

/**
 * Report every config of a derived app that still names Spernakit's security contact.
 *
 * @param repoRoot - The app
 * @param slug - The app's slug, which names its live config
 * @returns How many do
 */
export function reportTemplateSecurityContact(repoRoot: string, slug: string | undefined): number {
	const files = ['backend/src/config/defaults.json', 'config/example.json'];
	if (slug) files.push(path.posix.join('config', `${slug}.json`));
	const offenders = files.filter(
		(file) => readContact(readLocalFile(repoRoot, file)) === TEMPLATE_SECURITY_CONTACT,
	);
	if (offenders.length === 0) return 0;
	console.log("SECURITY CONTACT IS STILL SPERNAKIT'S:");
	for (const file of offenders) console.log(`  ${file}`);
	console.log(
		'  Set app.securityContact there to where reports about this app should go, a mailto:\n' +
			'  address or an https: page. Leave it empty ("") to serve no security.txt.',
	);
	console.log('');
	return offenders.length;
}
