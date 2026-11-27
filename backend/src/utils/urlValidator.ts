import { promises as dns } from 'node:dns';
import { BlockList, isIP } from 'node:net';

import { isLoopbackAddressOrHostname } from './loopback.ts';

interface WebhookValidationResult {
	/** Error message if validation failed, null if valid */
	error: null | string;
	/** Original hostname for Host header when using resolved IP */
	originalHost?: string;
	/** URL rewritten with the resolved IP to prevent DNS rebinding TOCTOU */
	resolvedUrl?: string;
}

/**
 * Validate a webhook/notification URL for SSRF protection.
 * Blocks private IPs, loopback, link-local, and non-HTTP schemes.
 * Performs DNS resolution to prevent DNS rebinding attacks where a hostname
 * resolves to a private IP address.
 *
 * @param url - The URL string to validate.
 * @returns Validation result with error message or resolved URL details.
 */
async function validateWebhookUrl(url: string): Promise<WebhookValidationResult> {
	let parsed: URL;
	try {
		parsed = new URL(url);
	} catch {
		return { error: 'Invalid URL format' };
	}

	// Only allow http and https schemes
	if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
		return {
			error: `Scheme '${parsed.protocol}' is not allowed; only http: and https: are permitted`,
		};
	}

	const hostname = parsed.hostname.toLowerCase();

	// Block loopback addresses
	if (isLoopbackAddressOrHostname(hostname)) {
		return { error: 'Loopback addresses are not allowed' };
	}

	// Block private IPv4 ranges and metadata endpoints (direct IP)
	if (isBlockedIpv4(hostname)) {
		return { error: 'Private/internal IP addresses are not allowed' };
	}

	// Block IPv6 link-local and loopback
	if (hostname.startsWith('[')) {
		const ipv6 = hostname.slice(1, -1);
		if (isBlockedIpv6(ipv6)) {
			return { error: 'Private/link-local IPv6 addresses are not allowed' };
		}
	}

	// DNS resolution check: resolve hostname and verify all IPs are public.
	// This prevents DNS rebinding attacks where a domain resolves to a private IP.
	const isDirectIp = /^(\d{1,3}\.){3}\d{1,3}$/.test(hostname) || hostname.startsWith('[');
	if (!isDirectIp) {
		const result = await resolveAndValidate(hostname);
		if (result.error) return { error: result.error };

		// Rewrite URL with resolved IP to prevent DNS rebinding TOCTOU
		const resolvedUrl = pinToAddress(url, result.ip);
		if (resolvedUrl === null) return { error: 'Resolved address could not be pinned' };
		return { error: null, originalHost: parsed.host, resolvedUrl };
	}

	return { error: null, resolvedUrl: url };
}

/**
 * The URL with its host replaced by the address it was validated against, so fetch can't resolve
 * the name a second time. An IPv6 address is bracketed: the URL hostname setter silently ignores a
 * bare one, which left the original name in place and the pin dropped.
 * @param url - The validated URL.
 * @param ip - The address it resolved to.
 * @returns The pinned URL, or null when the host could not be replaced.
 */
function pinToAddress(url: string, ip: string): null | string {
	const pinned = new URL(url);
	const original = pinned.hostname;
	pinned.hostname = ip.includes(':') ? `[${ip}]` : ip;
	return pinned.hostname === original ? null : pinned.toString();
}

interface ResolveResult {
	error?: string;
	ip: string;
}

/**
 * Resolve a hostname via DNS and check all resolved IPs against blocked ranges.
 * Returns the first safe resolved IP for URL rewriting.
 *
 * Uses `dns.lookup` (OS resolver via getaddrinfo) rather than `dns.resolve4` /
 * `dns.resolve6` (c-ares) so resolution honors the host's configured resolver
 * stack — c-ares returns ECONNREFUSED in environments where its inherited DNS
 * server list is unreachable, which otherwise blocks every public hostname.
 *
 * @param hostname - The hostname to resolve
 * @returns Resolve result with first safe IP, or error message
 */
async function resolveAndValidate(hostname: string): Promise<ResolveResult> {
	const ips: string[] = [];

	try {
		const records = await dns.lookup(hostname, { all: true });
		for (const record of records) {
			ips.push(record.address);
		}
	} catch {
		// Swallow and fall through to the empty-ips branch below so callers
		// receive the consistent "could not be resolved" error message.
	}

	if (ips.length === 0) {
		return { error: `Hostname '${hostname}' could not be resolved`, ip: '' };
	}

	for (const ip of ips) {
		if (isBlockedIpv4(ip)) {
			return { error: 'Hostname resolves to blocked private IP address', ip: '' };
		}
		if (isBlockedIpv6(ip)) {
			return { error: 'Hostname resolves to blocked private IPv6 address', ip: '' };
		}
	}

	// ips is guaranteed non-empty due to the length check above
	return { ip: ips[0]! };
}

/**
 * Blocked IPv6 ranges. Subnets rather than string prefixes, because the URL parser rewrites an
 * embedded IPv4 to hex (::169.254.169.254 becomes ::a9fe:a9fe), which a dotted or prefix test
 * misses. Loopback, unspecified, link-local (fe80::/10) and unique-local (fc00::/7) are internal.
 * IPv4-compatible (::/96), IPv4-mapped (::ffff:0:0/96), IPv4-translated (::ffff:0:0:0/96), NAT64
 * (64:ff9b::/96, 64:ff9b:1::/48) and 6to4 (2002::/16) addresses carry an IPv4 that a gateway or a
 * dual-stack host can reach, so they are blocked whole rather than decoded.
 */
const BLOCKED_IPV6 = new BlockList();
for (const [network, prefix] of [
	['::1', 128],
	['::', 128],
	['fe80::', 10],
	['fc00::', 7],
	['::', 96],
	['::ffff:0:0', 96],
	['::ffff:0:0:0', 96],
	['64:ff9b::', 96],
	['64:ff9b:1::', 48],
	['2002::', 16],
] as const) {
	BLOCKED_IPV6.addSubnet(network, prefix, 'ipv6');
}

/**
 * Check if an IPv6 address string falls within blocked ranges. The startup check
 * (configValidator-network-checks.ts) and the call-time check share it.
 *
 * @param ip - The IPv6 address to check, without brackets.
 * @returns True if the address is in a blocked range; false for anything that isn't IPv6.
 */
function isBlockedIpv6(ip: string): boolean {
	return isIP(ip) === 6 && BLOCKED_IPV6.check(ip, 'ipv6');
}

/**
 * Check if an IPv4 address string falls within blocked ranges.
 *
 * @param hostname - The hostname to check (may be an IP or domain).
 * @returns True if the IP is in a blocked range.
 */
function isBlockedIpv4(hostname: string): boolean {
	// Match dotted-decimal IPv4
	const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(hostname);
	if (!ipv4Match) return false;

	const [, a, b] = ipv4Match.map(Number) as [number, number, number, number, number];

	// 10.0.0.0/8
	if (a === 10) return true;
	// 172.16.0.0/12
	if (a === 172 && b !== undefined && b >= 16 && b <= 31) return true;
	// 192.168.0.0/16
	if (a === 192 && b === 168) return true;
	// 127.0.0.0/8 (loopback)
	if (a === 127) return true;
	// 169.254.0.0/16 (link-local / AWS metadata)
	if (a === 169 && b === 254) return true;
	// 100.64.0.0/10 (CGNAT / carrier-grade NAT shared address space)
	if (a === 100 && b !== undefined && b >= 64 && b <= 127) return true;
	// 0.0.0.0
	if (a === 0) return true;

	return false;
}

export { isBlockedIpv4, isBlockedIpv6, pinToAddress, validateWebhookUrl };
export type { WebhookValidationResult };
