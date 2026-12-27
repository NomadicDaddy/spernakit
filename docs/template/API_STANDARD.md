## Centralized HTTP client

- Use the centralized API client (`apiClient` from `api/client.ts`) for all app requests.
- App code must not use raw `fetch` outside the ApiClient (except tooling/scripts outside app runtime).

## Helpers

- The `ApiClient` class provides `get`, `post`, `put`, `delete` methods that return typed data directly (shape defined by backend envelope).
- Methods accept generic type parameters for type-safe responses.

## Error handling

- `ApiClient` throws `ApiError` for non-2xx responses. Handle errors in `handleResponse()`, not per-component try/catch for common cases.
- The shared handler covers 401 (session timeout), 403 (permission denied), and 5xx (server error) with toast notifications.
- Components should only opt into status-aware flows when necessary.

## Backend alignment

- Backend returns explicit HTTP status codes on all success paths.
- Client-side code should not special-case `200` vs `201` unless business logic requires it; `apiClient.postWithResponse` returns the raw `Response` for those cases.

## Consistency

- Keep method names, signatures, and return shapes consistent across template and implementations to avoid drift.

## TanStack Query Integration Pattern

### Cache Configuration

The defaults for every query and mutation are set once, in the `QueryClient` in `lib/queryClient.ts`: data is fresh for 5 minutes, unused data is kept for 10, `refetchOnWindowFocus` is off, and mutations are never retried. `lib/queryErrorPolicy.ts` decides which failed queries are retried. Do not repeat these values in a hook.

For data that changes often, use the shared shorter time:

```typescript
import { STALE_TIME_SHORT } from '@/lib/queryConfig'; // 30 seconds
```

### API Modules

Create one module per domain in `api/`, with plain functions that use the centralized API client. A request body goes in `body`, and query parameters go in `params` as strings:

```typescript
// api/resources.ts
import type { DataResponse, PaginatedResponse, SuccessResponse } from './types';

import { apiClient } from './client';

interface Resource {
	id: number;
	name: string;
}

interface ResourceInput {
	name: string;
}

function listResources(page: number, limit: number): Promise<PaginatedResponse<Resource>> {
	return apiClient.get<PaginatedResponse<Resource>>('/resources', {
		params: { limit: String(limit), page: String(page) },
	});
}

function createResource(input: ResourceInput): Promise<DataResponse<Resource>> {
	return apiClient.post<DataResponse<Resource>>('/resources', { body: input });
}

function updateResource(id: number, input: ResourceInput): Promise<DataResponse<Resource>> {
	return apiClient.put<DataResponse<Resource>>(`/resources/${id}`, { body: input });
}

function deleteResource(id: number): Promise<SuccessResponse> {
	return apiClient.delete<SuccessResponse>(`/resources/${id}`);
}

export { createResource, deleteResource, listResources, updateResource };
export type { Resource, ResourceInput };
```

### Custom Hooks

Create TanStack Query hooks in `hooks/` that wrap these functions. Put every input of the request in the query key:

```typescript
// hooks/useResources.ts
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { createResource, listResources } from '@/api/resources';

function useResources(page: number, limit: number) {
	return useQuery({
		queryFn: () => listResources(page, limit),
		queryKey: ['resources', { limit, page }],
	});
}

function useCreateResource() {
	const queryClient = useQueryClient();

	return useMutation({
		mutationFn: createResource,
		onSuccess: () => {
			void queryClient.invalidateQueries({ queryKey: ['resources'] });
		},
	});
}

export { useCreateResource, useResources };
```

### Component Usage

```typescript
// components/ResourceList.tsx
const { data, error, isLoading } = useResources(page, limit); // data.data is the list, data.total the count
const createMutation = useCreateResource();

const handleCreate = async (formData: ResourceInput) => {
	await createMutation.mutateAsync(formData);
};
```

## WebSocket Integration

- `useWebSocket` is a side-effect-only hook (returns `void`) called once in AppShell; it manages a `WebSocketManager` singleton that auto-connects when authenticated and auto-reconnects with exponential backoff
- Connection state is read via `useWsStore` (Zustand), not from the hook return value
- Two hooks, also called once in AppShell, turn messages into cache updates: `useCrudSocket` for shared data and `useNotificationSocket` for notifications
- Auto-refetch on window focus: **disabled** globally
- CRUD events are named in `WS_CRUD_EVENTS` in `spernakit-shared` (e.g., `user-created`) and arrive on the `*` channel; notifications arrive on `user:<id>` with the type `notification`

**Pattern**: to refresh a query when another client changes its data, add the event to the map in `hooks/useCrudSocket.ts`. No new subscription is needed:

```typescript
// hooks/useCrudSocket.ts
const CRUD_EVENT_INVALIDATION_MAP: Record<string, readonly string[]> = {
	// ... existing events
	[WS_CRUD_EVENTS.WORKSPACE_UPDATED]: ['workspaces'], // event: query key prefixes to invalidate
};
```

For anything else, subscribe through the store and unsubscribe on cleanup:

```typescript
const subscribe = useWsStore((s) => s.subscribe);
const unsubscribe = useWsStore((s) => s.unsubscribe);
const connectionState = useWsStore((s) => s.connectionState);

useEffect(() => {
	if (connectionState !== 'connected') return;
	const handler: WsMessageHandler = (message) => {
		// Check the message's type before using its data
	};
	subscribe(channel, handler);
	return () => unsubscribe(channel, handler);
}, [channel, connectionState, subscribe, unsubscribe]);
```

## Response Format Standards

### Success Response

```json
{
	"data": {
		// Payload here
	}
}
```

> **Note:** Success responses contain only the `data` field. The `code`, `error` and `message` fields, and the optional `details` and `requestId`, are present only in error responses.

### Error Response

```json
{
	"code": "RESOURCE_NOT_FOUND",
	"error": "Not found",
	"message": "Workspace not found"
}
```

The `details` field is an object, and is included only when additional context is available (e.g., when to try again):

```json
{
	"code": "RATE_LIMIT_EXCEEDED",
	"details": { "retryAfter": 60 },
	"error": "Too many requests",
	"message": "Rate limit exceeded. Try again in 60 seconds."
}
```

### Paginated Response

```json
{
	"data": [
		// Items here
	],
	"limit": 10,
	"page": 1,
	"total": 100
}
```

> **Note:** Pagination fields (`page`, `limit`, `total`) are at the top level alongside `data`, not nested in a `pagination` object. The `data` field is always an array of items.

---

## CSRF Token Handling

Spernakit uses CSRF (Cross-Site Request Forgery) tokens to protect authenticated state-changing requests.

### Token Lifecycle

1. **Login:** User authenticates successfully. The server generates an **HMAC-based** CSRF token using `createHmac('sha256', secret)` with a timestamp and nonce. The format is `<timestamp_hex>.<nonce_hex>.<hmac_hex>`. The signing secret is stored in the `users` table; the derived token is stateless (HMAC-verifiable) and not stored.
2. **Delivery:** The token is returned in both the `X-CSRF-Token` response header and the response body `data.csrfToken`.
3. **Storage:** The frontend stores the token in the Zustand `authStore`.
4. **Request:** The frontend includes the token in the `X-CSRF-Token` request header on all API calls via `getCsrfHeader()` in `api/requestHelpers.ts`.
5. **Validation:** The `csrfPlugin` validates the token on every state-changing request using **timing-safe comparison**.

### Protected Methods

CSRF validation applies to all **state-changing** HTTP methods:

- `POST`
- `PUT`
- `DELETE`
- `PATCH`

Safe methods (`GET`, `HEAD`, `OPTIONS`) are exempt from CSRF validation.

### Exempt Requests

- **API key authenticated requests:** Requests authenticated via API key bypass CSRF validation (the API key itself serves as proof of intent).
- **Unauthenticated requests:** Public endpoints that do not require a logged-in user are not subject to CSRF checks.

### Error Response

When CSRF validation fails, the server returns:

```json
{
	"code": "AUTH_CSRF_TOKEN_INVALID",
	"error": "Unauthorized",
	"message": "CSRF validation failed"
}
```

**HTTP Status:** 403 Forbidden

### Implementation Files

| Component            | File Path                            |
| -------------------- | ------------------------------------ |
| CSRF plugin          | `backend/src/plugins/csrf.ts`        |
| Login (token return) | `backend/src/routes/auth/login.ts`   |
| Frontend helpers     | `frontend/src/api/requestHelpers.ts` |
| Frontend API client  | `frontend/src/api/client.ts`         |
| Auth store           | `frontend/src/stores/authStore.ts`   |

### Request Header Summary

All authenticated API requests include these headers:

| Header           | Source                  | Purpose                       |
| ---------------- | ----------------------- | ----------------------------- |
| `X-CSRF-Token`   | Auth store (from login) | CSRF protection               |
| `X-Request-ID`   | `correlationId.ts`      | Request tracing               |
| `X-Session-ID`   | `correlationId.ts`      | Session-level correlation     |
| `X-Workspace-ID` | `workspaceStore`        | Workspace context (if active) |
| `Content-Type`   | Static                  | `application/json`            |
