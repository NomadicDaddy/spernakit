type BugMetadata = null | Record<string, unknown>;

/**
 * The page address without anything that can carry a credential.
 *
 * @param value - What the report calls its page URL
 * @returns The origin and path, or undefined when the value is not a web address
 */
function pageAddress(value: unknown): string | undefined {
	if (typeof value !== 'string' || !URL.canParse(value)) return undefined;
	const { origin, pathname, protocol } = new URL(value);
	return protocol === 'http:' || protocol === 'https:' ? `${origin}${pathname}` : undefined;
}

/**
 * Report metadata whose page URL has lost its user info, query and fragment.
 *
 * A page address can carry a one-time token in its query or fragment, and a report is kept for good
 * and read by every administrator. This runs before a report is stored and again when one is
 * answered, because rows stored earlier still hold the full address. A URL that cannot be read is
 * left out; every other field is kept as it came.
 *
 * @param metadata - The metadata as submitted or as stored
 * @returns The same metadata with a safe `url`, or without one
 */
function withSafePageUrl<T extends BugMetadata>(metadata: T): T {
	if (metadata === null || !('url' in metadata)) return metadata;
	const { url, ...rest } = metadata;
	const address = pageAddress(url);
	return (address === undefined ? rest : { ...rest, url: address }) as T;
}

export { withSafePageUrl };
