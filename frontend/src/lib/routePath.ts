/** Replace the changing parts of an address (IDs, UUIDs, tokens) with placeholders. */
export function sanitizePathname(pathname: string): string {
	return pathname
		.replace(/\/\d+/g, '/:id')
		.replace(/\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '/:uuid')
		.replace(/\/[A-Za-z0-9_-]{20,}/g, '/:token');
}
