/**
 * Request body text read before Elysia's parse stage, for the two hooks that need the body after it.
 *
 * Elysia's parse consumes the body of any route that reads or validates it, and it runs before the
 * transform stage where authPlugin's derive and authRateLimitPlugin's limiter run. A
 * `request.clone()` there throws "Body is disturbed or locked": a signed API-key request with a
 * body answered 500, and the account-level login limit never found its account. Each of those
 * plugins captures the text here from its onRequest hook, which runs before parse, and only for the
 * requests it needs: an X-API-Key request carrying the full signing set, and a POST to one of the
 * two account paths. Every other request, file uploads included, reaches the parser untouched.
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
