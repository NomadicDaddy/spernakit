/**
 * Request body text read before Elysia's parse stage, for the hook that needs the exact text after it.
 *
 * Elysia's parse consumes the body of any route that reads or validates it, and it runs before the
 * transform stage where authPlugin's derive runs. A `request.clone()` there throws "Body is
 * disturbed or locked", so a signed API-key request with a body answered 500. The plugin captures the
 * text here from its onRequest hook, which runs before parse, and only for an X-API-Key request
 * carrying the full signing set, because the signature covers the exact text. Every other request,
 * file uploads included, reaches the parser untouched. A hook that needs only the values reads the
 * parsed body instead, as authRateLimitPlugin does.
 *
 * The stored promise never rejects. A body that fails to read (the client closed the connection
 * mid-body) resolves to null, because a rejecting promise nobody awaited, when the request was
 * refused first or never reached the hook, would be an unhandled rejection, and app.ts makes that
 * fatal. A caller treats null, or a request that was never captured, as a body it could not read.
 */
const capturedBodies = new WeakMap<Request, Promise<null | string>>();

/**
 * Start reading the request's body text, once, from a clone; call from onRequest, before parse.
 *
 * @param request - The incoming request, the same object every later hook receives
 */
function captureBodyText(request: Request): void {
	if (capturedBodies.has(request)) return;
	let text: Promise<null | string>;
	try {
		text = request
			.clone()
			.text()
			.catch(() => null);
	} catch {
		text = Promise.resolve(null);
	}
	capturedBodies.set(request, text);
}

/**
 * The body text captured before parse.
 *
 * @param request - The request captureBodyText saw
 * @returns The text, or null when it was never captured or could not be read
 */
function readCapturedBody(request: Request): Promise<null | string> {
	return capturedBodies.get(request) ?? Promise.resolve(null);
}

export { captureBodyText, readCapturedBody };
