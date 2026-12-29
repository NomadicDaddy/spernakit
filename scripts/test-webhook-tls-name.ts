#!/usr/bin/env bun
/**
 * Regression coverage for the certificate name an alert webhook is verified against.
 *
 * An alert webhook is sent to the IP address that passed the SSRF check, with the original name in
 * the Host header, so a second DNS answer cannot redirect it. Nothing told the TLS layer which
 * name to verify, so it verified the IP, which no public certificate names, and every HTTPS
 * webhook to a hostname failed with a certificate error.
 *
 * This gate runs offline. It holds that the name handed to TLS is the configured hostname exactly
 * when the request is pinned and HTTPS, and that the request really carries it. The end-to-end
 * behaviour needs a certificate a public authority signed, so it was measured by hand against a
 * real host when the fix landed rather than in this gate.
 *
 * It also holds the webhook URL out of the logs. An incoming-webhook URL often carries its
 * credential in the path or the userinfo, and a failed URL validation logged the whole URL on every
 * retry. The validation failure now logs only the host, and the configured URL is registered for
 * value redaction, so it is censored wherever else it appears in a log line. Runtime Config shows
 * only its host, and a failed request passes on only the error's code
 * (lib/webhook-address-checks.ts).
 */
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { checkWebhookUrlSsrf } from '../backend/src/config/configValidator-network-checks.ts';
import {
	tlsServerName,
	webhookLogHost,
} from '../backend/src/services/notification/alertWebhook.ts';
import {
	LOG_SECRET_REDACTION_HOOKS,
	registerLogSecretValues,
} from '../backend/src/utils/logSecretRedaction.ts';
import {
	isBlockedIpv6,
	pinToAddress,
	validateWebhookUrl,
} from '../backend/src/utils/urlValidator.ts';
import { checkWebhookAddress } from './lib/webhook-address-checks.ts';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const failures: string[] = [];
let checks = 0;

function equal(actual: unknown, expected: unknown, message: string): void {
	checks += 1;
	if (actual !== expected) {
		failures.push(`${message}: expected ${String(expected)}, got ${String(actual)}`);
	}
}

equal(
	tlsServerName('https://hooks.example.com/services/abc', true),
	'hooks.example.com',
	'A pinned HTTPS webhook is verified against its hostname',
);
equal(
	tlsServerName('https://hooks.example.com:8443/x', true),
	'hooks.example.com',
	'The port is not part of the name',
);
equal(
	tlsServerName('http://hooks.example.com/x', true),
	undefined,
	'A plain HTTP webhook has no certificate to verify',
);
equal(
	tlsServerName('https://203.0.113.10/x', false),
	undefined,
	'A webhook configured as an IP is not rewritten, so the default check applies',
);

const source = readFileSync(
	join(repoRoot, 'backend', 'src', 'services', 'notification', 'alertWebhook.ts'),
	'utf8',
);
equal(
	/tls:\s*\{\s*serverName\s*\}/.test(source),
	true,
	'The webhook request must pass the server name to TLS',
);
equal(
	/tlsServerName\(alerting\.webhook\.url, validation\.originalHost !== undefined\)/.test(source),
	true,
	'The sender must derive the name from the configured URL and whether it was pinned',
);

equal(
	webhookLogHost('https://hook-user:hook-pass@hooks.example.com:8443/services/T0/B0/k3y?t=1'),
	'hooks.example.com:8443',
	'The logged host drops the userinfo, path and query',
);
equal(
	webhookLogHost('not a url'),
	'[unparseable]',
	'An unparseable webhook URL is logged as a placeholder',
);
equal(
	/url:\s*alerting\.webhook\.url/.test(source),
	false,
	'No log entry may carry the configured webhook URL itself',
);
equal(
	/host:\s*webhookLogHost\(alerting\.webhook\.url\)/.test(source),
	true,
	'The validation failure logs the webhook host',
);

/** Runs a value through the redaction hook exactly as pino does, and returns what it would log. */
function logged(value: unknown): string {
	let seen: unknown;
	const capture = (first: unknown): void => {
		seen = first;
	};
	LOG_SECRET_REDACTION_HOOKS.logMethod?.call(
		{} as never,
		[value, 'probe'] as never,
		capture as never,
		30,
	);
	return JSON.stringify(seen);
}

const webhookUrl = 'https://hooks.example.com/services/T0/B0/webhook-path-credential';
const otherUrl = 'https://status.example.com/services/not-a-secret-path';
registerLogSecretValues({ alerting: { webhook: { url: webhookUrl } }, other: { url: otherUrl } });
const line = logged({ error: `connect failed for ${webhookUrl}`, link: otherUrl });
equal(
	line.includes('webhook-path-credential'),
	false,
	'The configured webhook URL is censored anywhere in a log line',
);
equal(
	(JSON.parse(line) as { link?: string }).link,
	otherUrl,
	'A url under an unregistered path is left as it was',
);

await checkWebhookAddress(equal, logged);

// The SSRF validator (webhook-ssrf-ipv6-hardening). Literal IPs only, so nothing here resolves DNS.
const bare = new URL('https://hooks.example.com/x');
bare.hostname = '2606:4700::1111';
equal(bare.hostname, 'hooks.example.com', 'A bare IPv6 hostname assignment is silently ignored');
equal(
	pinToAddress('https://hooks.example.com/x?y=1', '203.0.113.10'),
	'https://203.0.113.10/x?y=1',
	'An IPv4 address replaces the host',
);
equal(
	pinToAddress('https://hooks.example.com:8443/x', '2606:4700::1111'),
	'https://[2606:4700::1111]:8443/x',
	'An IPv6 address replaces the host, bracketed',
);
equal(
	pinToAddress('https://hooks.example.com/x', 'hooks.example.com'),
	null,
	'A pin that leaves the host unchanged is refused',
);
equal(
	/error: result\.error,\s+host: webhookLogHost\(alerting\.webhook\.url\),\s+statusCode/.test(
		source,
	),
	true,
	'A failed request logs the reason and the host, and nothing else about the address',
);
equal(
	/resolvedUrl \?\? alerting\.webhook\.url/.test(source),
	false,
	'The sender never falls back to the configured URL',
);

// The listed IPv4-embedding, NAT64, 6to4 and link-local literals, and the six literal metadata and
// container-credential endpoints. This pure harness makes no claim about the other three,
// metadata.google.internal, metadata.goog and metadata: they are names, which rely on send-time
// OS resolution and the address validation in resolveAndValidate, and startup does no DNS.
// ::ffff:8.8.8.8 is a public address, mapped: the whole IPv4-mapped range is refused (Roger
// #69143, Morticia #69145), since a mapped literal has no use in a webhook URL.
const BLOCKED = [
	'http://[::ffff:8.8.8.8]/',
	'http://[::169.254.169.254]/',
	'http://[::7f00:1]/',
	'http://[::ffff:0:169.254.169.254]/',
	'http://[::ffff:169.254.169.254]/',
	'http://[64:ff9b::169.254.169.254]/',
	'http://[64:ff9b::10.0.0.5]/',
	'http://[2002:a9fe:a9fe::1]/',
	'http://[fe90::1]/',
	'http://[::1]/',
	'http://[fd00:ec2::254]/',
	'http://[fd00:ec2::23]/',
	'http://169.254.169.254/',
	'http://169.254.170.2/',
	'http://169.254.170.23/',
	'http://100.100.100.200/',
];
for (const url of BLOCKED) {
	const result = await validateWebhookUrl(url);
	equal(result.error !== null, true, `${url} is refused at call time`);
	equal(checkWebhookUrlSsrf(url).length, 1, `${url} is refused at startup`);
}
for (const url of [
	'http://[2606:4700::1111]/',
	'http://[2001:4860:4860::8888]/',
	'https://203.0.113.10/',
]) {
	const result = await validateWebhookUrl(url);
	equal(result.error, null, `${url} is allowed at call time`);
	equal(checkWebhookUrlSsrf(url).length, 0, `${url} is allowed at startup`);
}
equal(isBlockedIpv6('203.0.113.10'), false, 'An IPv4 address is not judged as IPv6');

if (failures.length === 0) {
	console.log(`Webhook TLS name and log checks passed (${String(checks)} assertions).`);
} else {
	console.error('[FAIL] Webhook TLS name and log regression:');
	for (const failure of failures) console.error(' -', failure);
	process.exit(1);
}
