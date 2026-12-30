# API Documentation

Reference for the Spernakit backend API endpoints.

## Table of Contents

1. [Base URL & Authentication](#base-url--authentication)
2. [Deprecation Policy](#deprecation-policy)
3. [Response Format](#response-format)
4. [Authentication Endpoints](#authentication-endpoints)
5. [OAuth Authentication](#oauth-authentication)
6. [User Management](#user-management)
7. [User API Keys](#user-api-keys)
8. [User Bulk Operations](#user-bulk-operations)
9. [Workspaces](#workspaces)
10. [Dashboard Management](#dashboard-management)
11. [Files](#files)
12. [Tasks](#tasks)
13. [Business Metrics](#business-metrics)
14. [Audit Logs](#audit-logs)
15. [System & Health Endpoints](#system--health-endpoints)
16. [Health Checks & Alerts](#health-checks--alerts)
17. [System Backup](#system-backup)
18. [Notification System](#notification-system)
19. [Settings Management](#settings-management)
20. [Settings - SMTP & Email](#settings---smtp--email)
21. [Settings - Authentication Security](#settings---authentication-security)
22. [Error Handling](#error-handling)
23. [Additional Endpoints](#additional-endpoints)

---

## Base URL & Authentication

### Base URL

All API endpoints are served under `/api/v1/`:

```
{server.frontendUrl}/api/v1
```

### API Versioning Strategy

Spernakit uses **URL path versioning**:

- **Current version:** `v1` (all endpoints under `/api/v1/`)
- **Version format:** `v{major}` (e.g., `v1`, `v2`)
- **Breaking changes** require a new major version (new prefix like `/api/v2/`)
- **Non-breaking additions** (new fields, new endpoints) are added to the current version
- **Clients** should always include the version prefix in API calls

When a new API version is introduced, the previous version will remain available for a transition period to allow clients to migrate.

---

## Deprecation Policy

Spernakit follows a straightforward deprecation process for API changes.

### Process for Introducing Breaking Changes

1. **Identify the change** -- Determine whether the change is breaking (removing a field, changing response shape, removing an endpoint) or non-breaking (adding a field, adding an endpoint).
2. **Non-breaking changes** are added directly to the current API version with no deprecation needed.
3. **Breaking changes** -- Create the new endpoint or version with the updated behavior, update the CHANGELOG and API documentation, then remove the old endpoint. For downstream apps with external API consumers, introduce a notice period before removal.

### OpenAPI / Swagger

The backend provides an OpenAPI 3.0 specification and an interactive Swagger UI. Both endpoints are
served in development only; production builds do not mount them. The examples use the default
backend port, 3331; yours is `server.backendPort` in `config/{slug}.json`, and setup prints the
backend URL.

- **Interactive UI** (development only): `GET /api/v1/docs`
- **Raw JSON Spec** (development only): `GET /api/v1/docs/json`

#### OpenAPI Version Info

- `info.version`: the **application** version (from root `package.json`)

### Authentication

Sessions authenticate with an HTTP-only cookie set at login. Its name is `security.authCookieName`
(template default `spernakit_auth`). A bearer token does not establish a session.

```bash
curl -c cookies.txt -H 'Content-Type: application/json' -H 'Origin: http://localhost:3330' \
	-d '{"username":"...","password":"..."}' http://localhost:3331/api/v1/auth/login
curl -b cookies.txt http://localhost:3331/api/v1/auth/me
```

`Origin` is the frontend's address, `http://localhost:3330` by default. If your `server.frontendUrl`
differs, send that one. Without an accepted `Origin` or `Referer`, login answers HTTP 403 with
`AUTH_CSRF_ORIGIN_REJECTED`, even when the password is right.

Programmatic API-key access is also supported: an `X-API-Key` header **plus a mandatory
HMAC-SHA256 request signature** (`X-API-Signature`, `X-API-Timestamp`, `X-API-Nonce`,
`X-API-Version: 2`). The key alone never authenticates. See
[API Key Authentication](API_KEY_AUTHENTICATION.md).

### Role-Based Access Control

The API implements a 5-tier role system:

- **SYSOP** (Level 5) - System administrator
- **ADMIN** (Level 4) - Application administrator
- **MANAGER** (Level 3) - Team and user manager
- **OPERATOR** (Level 2) - Standard operator
- **VIEWER** (Level 1) - Read-only access

---

## Response Format

The HTTP status says whether a request succeeded; there is no `success` field around an answer. The types
are in `shared/src/apiTypes.ts`. The two public health endpoints (`/health` and `/health/ready`) and file
downloads answer without this envelope.

### One Item, or a List Without Pages (`DataResponse`)

```json
{
	"data": { "id": 1, "name": "Engineering" }
}
```

### Paginated List (`PaginatedResponse`)

```json
{
	"data": [{ "id": 1, "name": "Engineering" }],
	"limit": 20,
	"page": 1,
	"total": 1
}
```

### Change Without a Result (`SuccessResponse`)

```json
{
	"data": null
}
```

### Error Response (`ErrorResponse`)

```json
{
	"code": "VALIDATION_FAILED",
	"error": "Validation failed",
	"message": "Email is required",
	"requestId": "442d7ba6-1f4e-469c-ac35-0e430c06bacc"
}
```

- `code` is one of the codes in `shared/src/errorCodes.ts`. Use it, not the text, to tell errors apart.
- `error` is a short title and `message` the details.
- `requestId` (optional) finds the request in the server log.
- `details` (optional) is an object with more about the error, such as when to try again.

---

## Authentication Endpoints

### POST /api/v1/auth/login

Authenticate user and receive JWT token.

**Request Body:**

```json
{
	"password": "Example-Passw0rd",
	"username": "user@example.com"
}
```

**Response (200):**

```json
{
	"data": {
		"email": "admin@example.com",
		"id": 1,
		"role": "ADMIN",
		"roleLabels": {},
		"username": "admin"
	}
}
```

**Errors:**

- `401` - Invalid credentials
- `429` - Too many login attempts

When the user has MFA enabled, the response is `{ "data": { "mfaRequired": true, "mfaToken": "..." } }` instead - complete login via `POST /api/v1/auth/mfa/verify`.

### POST /api/v1/auth/mfa/verify

Complete an MFA-gated login. Exchanges the short-lived `mfaToken` from the login response plus a TOTP code for full auth tokens (no prior authentication required).

**Request Body:**

```json
{
	"code": "123456",
	"mfaToken": "<mfaToken from login response>"
}
```

**Response (200):** Same shape as a successful login (sets auth cookies).

**Errors:**

- `401` - MFA challenge token invalid/expired (`AUTH_MFA_TOKEN_INVALID`) or wrong code (`AUTH_MFA_INVALID_CODE`)
- `429` - Too many MFA attempts

### POST /api/v1/auth/register

Register a new user account (public endpoint).

**Request Body:**

```json
{
	"confirmPassword": "SecurePassword123!",
	"email": "newuser@example.com",
	"password": "SecurePassword123!",
	"username": "newuser"
}
```

**Response (201):**

```json
{
	"data": {
		"message": "Registration successful. Please check your email."
	}
}
```

**Errors:**

- `400` - Validation failed (weak password, missing fields)

An email or username that is already taken gets the same `201` answer, so that nobody can find out which accounts exist. No account is created then.

### POST /api/v1/auth/logout

Logout user and clear authentication cookie. Ends this sign-in only; the user's sign-ins on other browsers stay signed in.

**Auth:** none required. With a valid browser session, send the `X-CSRF-Token` header. Without
one, the cookies are still cleared, once the request passes the origin check.

**Response (200):**

```json
{
	"data": null
}
```

### GET /api/v1/auth/me

Get current authenticated user information (validates JWT from cookie).

**Headers:** Authenticated cookie

**Response (200):**

```json
{
	"data": {
		"email": "admin@example.com",
		"id": 1,
		"requiresPasswordChange": false,
		"role": "ADMIN",
		"roleLabels": {},
		"username": "admin"
	}
}
```

### POST /api/v1/auth/refresh

Refresh access token using refresh cookie. Rotates the refresh token within its sign-in's family.

**Response (200):**

```json
{
	"data": null
}
```

**Response (401):** `AUTH_TOKEN_REVOKED` when an already rotated refresh token is presented again; that sign-in is ended and the user's other sign-ins are not. `AUTH_TOKEN_INVALID` when the token belongs to a sign-in that has already ended.

### POST /api/v1/auth/forgot-password

Request a password reset email.

**Request Body:**

```json
{
	"email": "user@example.com"
}
```

**Response (200):**

```json
{
	"data": null
}
```

### POST /api/v1/auth/reset-password

Reset password with token.

**Request Body:**

```json
{
	"password": "New-Example-Passw0rd",
	"token": "reset-token-string"
}
```

**Response (200):**

```json
{
	"data": null
}
```

---

## User Management

### GET /api/v1/users

List all users with pagination and filtering.

**Access:** ADMIN+

**Query Parameters:**

- `page` (number, default: 1) - Page number
- `limit` (number, default: 20) - Items per page
- `search` (string) - Search by username or email
- `role` (string) - Filter by role

**Response (200):**

```json
{
	"data": [
		{
			"createdAt": "2026-01-10T08:00:00.000Z",
			"email": "admin@example.com",
			"emailVerified": true,
			"failedLoginAttempts": 0,
			"id": 1,
			"lastLoginAt": "2026-01-15T14:30:00.000Z",
			"lockedUntil": null,
			"role": "ADMIN",
			"updatedAt": "2026-01-15T14:30:00.000Z",
			"username": "admin"
		}
	],
	"limit": 20,
	"page": 1,
	"total": 1
}
```

### GET /api/v1/users/:id

Get user by ID.

**Access:** ADMIN+

**Response (200):**

```json
{
	"data": {
		"createdAt": "2026-01-10T08:00:00.000Z",
		"email": "admin@example.com",
		"emailVerified": true,
		"failedLoginAttempts": 0,
		"id": 1,
		"lastLoginAt": "2026-01-15T14:30:00.000Z",
		"lockedUntil": null,
		"role": "ADMIN",
		"updatedAt": "2026-01-15T14:30:00.000Z",
		"username": "admin"
	}
}
```

### POST /api/v1/users

Create a new user.

**Access:** ADMIN+

**Request Body:**

```json
{
	"email": "newuser@example.com",
	"password": "Example-Passw0rd",
	"role": "OPERATOR",
	"username": "newuser"
}
```

**Response (201):**

```json
{
	"data": {
		"createdAt": "2026-01-10T08:00:00.000Z",
		"email": "newuser@example.com",
		"emailVerified": false,
		"failedLoginAttempts": 0,
		"id": 2,
		"lastLoginAt": null,
		"lockedUntil": null,
		"role": "OPERATOR",
		"updatedAt": "2026-01-15T14:30:00.000Z",
		"username": "newuser"
	}
}
```

### PUT /api/v1/users/:id

Update user information.

**Access:** ADMIN+

**Request Body:**

```json
{
	"email": "updated@example.com",
	"role": "VIEWER",
	"username": "updateduser"
}
```

**Response (200):**

```json
{
	"data": {
		"createdAt": "2026-01-10T08:00:00.000Z",
		"email": "updated@example.com",
		"emailVerified": false,
		"failedLoginAttempts": 0,
		"id": 2,
		"lastLoginAt": null,
		"lockedUntil": null,
		"role": "VIEWER",
		"updatedAt": "2026-01-15T14:30:00.000Z",
		"username": "updateduser"
	}
}
```

### DELETE /api/v1/users/:id

Delete user (soft delete).

**Access:** ADMIN+

**Response (200):**

```json
{
	"data": null
}
```

---

## Audit Logs

### GET /api/v1/audit-logs

List audit logs with filtering and pagination.

**Authorization:** ADMIN or SYSOP

**Query Parameters:**

- `page` (number, optional) - Page number (default: 1)
- `limit` (number, optional) - Items per page (default: 20, max: 100)
- `action` (string, optional) - Filter by action (e.g., user.login, workspace.create)
- `userId` (number, optional) - Filter by user ID
- `search` (string, optional) - Free-text search
- `dateFrom` (string, optional) - Start date filter (ISO 8601)
- `dateTo` (string, optional) - End date filter (ISO 8601)
- `fields` (string, optional) - Comma-separated list of fields to return

**Response (200):**

```json
{
	"data": [
		{
			"action": "user.login",
			"createdAt": "2026-01-15T14:30:00.000Z",
			"details": null,
			"id": 150,
			"impersonatedBy": null,
			"impersonatorUsername": null,
			"ipAddress": "192.168.1.10",
			"resource": "users",
			"resourceId": "1",
			"status": 200,
			"submittedUsername": null,
			"userId": 1,
			"username": "admin"
		}
	],
	"limit": 20,
	"page": 1,
	"total": 150
}
```

---

## System & Health Endpoints

### GET /api/v1/health

Basic health check (no authentication required). Returns the overall status and last check time only - no internal details such as schema version are disclosed.

**Response (200):**

```json
{
	"lastChecked": "2026-01-01T00:00:00.000Z",
	"status": "healthy"
}
```

`status` is one of `healthy`, `degraded`, or `unhealthy`.

### GET /api/v1/health/ready

Readiness probe for orchestrators (Kubernetes, Docker Swarm). No authentication required. Uses a short 5-second cache so orchestrators notice database outages quickly.

**Response (200)** - application is ready to accept traffic (`degraded` deliberately stays 200):

```json
{
	"ready": true,
	"status": "healthy"
}
```

**Response (503)** - application is not ready (e.g., database unreachable):

```json
{
	"ready": false,
	"status": "unhealthy"
}
```

### GET /api/v1/health/details

Get detailed health check results.

**Access:** OPERATOR+

**Response (200):** Detailed health check data including database, memory, filesystem checks.

### GET /api/v1/health/history

Get health check history and active alerts.

**Access:** ADMIN+

**Response (200):** Health check history array and active alerts.

### GET /api/v1/system/dashboard

Get dashboard statistics.

**Access:** OPERATOR+

**Response (200):**

```json
{
	"data": {
		"auditEvents": 150,
		"metrics": {
			"activeConnections": 2,
			"cpuUsage": 23.1,
			"memoryUsage": 45.2,
			"requestCount": 500
		},
		"systemHealth": "healthy",
		"totalUsers": 5,
		"unreadNotifications": 3
	}
}
```

`cpuUsage` is `null` just after a start, until the server has measured it. The same goes for
`GET /api/v1/system/metrics`.

### GET /api/v1/system/metrics

Get system metrics with history.

**Access:** OPERATOR+

**Query Parameters:**

- `hours` (number, default: 24) - Hours of history to retrieve
- `limit` (number, default: 100) - Maximum data points

**Response (200):**

```json
{
	"data": {
		"current": {
			"activeConnections": 2,
			"cpuUsage": 23.1,
			"memoryFree": 8589934592,
			"memoryTotal": 17179869184,
			"memoryUsage": 50,
			"requestCount": 500,
			"timestamp": "2026-01-15T14:30:00.000Z"
		},
		"history": [
			{
				"cpuUsage": 21.4,
				"heapTotal": 19137536,
				"heapUsed": 28028211,
				"memoryUsage": 49.8,
				"rss": 169156608,
				"timestamp": "2026-01-15T14:25:00.000Z"
			}
		],
		"latest": {
			"cpuUsage": 21.4,
			"heapTotal": 19137536,
			"heapUsed": 28028211,
			"memoryUsage": 49.8,
			"rss": 169156608,
			"timestamp": "2026-01-15T14:25:00.000Z"
		}
	}
}
```

### POST /api/v1/system/web-vitals

Receive frontend Core Web Vitals batch.

**Access:** All authenticated users

**Request Body:**

```json
{
	"metrics": [
		{
			"name": "LCP",
			"navigationType": "navigate",
			"rating": "good",
			"value": 1200
		}
	],
	"timestamp": "2024-01-01T00:00:00.000Z",
	"url": "/dashboard"
}
```

**Response:** 204 No Content

### GET /api/v1/system/web-vitals

Get Core Web Vitals summary.

**Access:** OPERATOR+

**Query Parameters:**

- `hours` (number, default: 24) - Hours of history

---

## Notification System

### GET /api/v1/notifications

List notifications with filtering and pagination.

**Access:** VIEWER+ (users see only their own notifications)

**Query Parameters:**

- `page` (number, default: 1) - Page number
- `limit` (number, default: 20) - Items per page
- `readStatus` (string) - Filter by read status (all, read, unread)
- `type` (string) - Filter by type (info, success, warning, error)

**Response (200):**

```json
{
	"data": [
		{
			"createdAt": "2026-01-15T14:30:00.000Z",
			"createdBy": null,
			"deletedAt": null,
			"deletedBy": null,
			"id": 1,
			"isDeleted": false,
			"message": "Your account has been created successfully",
			"metadata": null,
			"readAt": null,
			"title": "Welcome!",
			"type": "success",
			"userId": 1,
			"workspaceId": 1
		}
	],
	"limit": 20,
	"page": 1,
	"total": 1
}
```

### GET /api/v1/notifications/statistics

Get notification statistics.

**Access:** VIEWER+ (users see only their own statistics)

**Response (200):**

```json
{
	"data": {
		"byType": {
			"error": 1,
			"info": 4,
			"success": 3,
			"warning": 2
		},
		"read": 7,
		"total": 10,
		"unread": 3
	}
}
```

### GET /api/v1/notifications/unread-count

Get unread notification count.

**Access:** VIEWER+

**Response (200):**

```json
{
	"data": {
		"count": 3
	}
}
```

### GET /api/v1/notifications/:id

Get notification by ID.

**Access:** VIEWER+ (users can only access their own notifications)

**Response (200):**

```json
{
	"data": {
		"createdAt": "2026-01-15T14:30:00.000Z",
		"createdBy": null,
		"deletedAt": null,
		"deletedBy": null,
		"id": 1,
		"isDeleted": false,
		"message": "Your account has been created successfully",
		"metadata": null,
		"readAt": null,
		"title": "Welcome!",
		"type": "success",
		"userId": 1,
		"workspaceId": 1
	}
}
```

### POST /api/v1/notifications

Create a new notification for yourself.

**Access:** All authenticated users

**Request Body:**

```json
{
	"message": "The system will be updated tonight at 2 AM",
	"title": "System Update",
	"type": "info"
}
```

**Response (201):**

```json
{
	"data": {
		"createdAt": "2026-01-15T14:30:00.000Z",
		"createdBy": null,
		"deletedAt": null,
		"deletedBy": null,
		"id": 2,
		"isDeleted": false,
		"message": "The system will be updated tonight at 2 AM",
		"metadata": null,
		"readAt": null,
		"title": "System Update",
		"type": "info",
		"userId": 1,
		"workspaceId": 1
	}
}
```

### POST /api/v1/notifications/broadcast

Broadcast notification to all users or specific role.

**Access:** ADMIN+

**Request Body:**

```json
{
	"message": "System maintenance scheduled",
	"roleFilter": "OPERATOR",
	"title": "Maintenance Notice",
	"type": "warning"
}
```

**Response (200):**

```json
{
	"data": {
		"count": 3
	}
}
```

### PUT /api/v1/notifications/:id/read

Mark notification as read.

**Access:** VIEWER+ (users can only mark their own notifications)

**Response (200):**

```json
{
	"data": null
}
```

### PUT /api/v1/notifications/read-all

Mark all unread notifications as read for the authenticated user.

**Access:** VIEWER+

**Response (200):**

```json
{
	"data": {
		"count": 5
	}
}
```

### DELETE /api/v1/notifications/:id

Delete notification.

**Access:** VIEWER+ (users can only delete their own notifications)

**Response (200):**

```json
{
	"data": null
}
```

### POST /api/v1/notifications/bulk-delete

Bulk delete notifications (POST for reliable body handling).

**Access:** VIEWER+

**Request Body:**

```json
{
	"ids": [1, 2, 3]
}
```

**Response (200):**

```json
{
	"data": {
		"count": 3
	}
}
```

---

## Settings Management

### GET /api/v1/settings

List all system settings.

**Access:** ADMIN, SYSOP

**Response (200):**

```json
{
	"data": [
		{
			"createdAt": "2026-01-10T08:00:00.000Z",
			"createdBy": null,
			"deletedAt": null,
			"deletedBy": null,
			"description": "Show Workspaces in navigation",
			"id": 9,
			"isDeleted": false,
			"isEncrypted": false,
			"key": "app.workspaces_enabled",
			"updatedAt": "2026-01-15T14:30:00.000Z",
			"updatedBy": 1,
			"value": "true"
		}
	]
}
```

### GET /api/v1/settings/:key

Get specific setting by key.

**Access:** ADMIN+

**Response (200):**

```json
{
	"data": {
		"createdAt": "2026-01-10T08:00:00.000Z",
		"createdBy": null,
		"deletedAt": null,
		"deletedBy": null,
		"description": "Show Workspaces in navigation",
		"id": 9,
		"isDeleted": false,
		"isEncrypted": false,
		"key": "app.workspaces_enabled",
		"updatedAt": "2026-01-15T14:30:00.000Z",
		"updatedBy": 1,
		"value": "true"
	}
}
```

### PUT /api/v1/settings/:key

Create or update an app feature or notification setting. Other keys answer 400.

**Access:** ADMIN+

`value` is a string that holds JSON: `true` or `false`, or for `app.default_layout_mode`
`"sidebar"` or `"topbar"`, with the quotation marks. Anything else answers 400 and leaves the setting
as it was.

**Request Body:**

```json
{
	"description": "Show Workspaces in navigation",
	"value": "true"
}
```

**Response (200):**

```json
{
	"data": {
		"createdAt": "2026-01-10T08:00:00.000Z",
		"createdBy": null,
		"deletedAt": null,
		"deletedBy": null,
		"description": "Show Workspaces in navigation",
		"id": 9,
		"isDeleted": false,
		"isEncrypted": false,
		"key": "app.workspaces_enabled",
		"updatedAt": "2026-01-15T14:30:00.000Z",
		"updatedBy": 1,
		"value": "true"
	}
}
```

### GET /api/v1/settings/user

Get user UI settings.

**Access:** All authenticated users

**Response (200):**

```json
{
	"data": {
		"appTheme": "default",
		"containerWidth": "centered",
		"dateFormat": "MM/DD/YYYY",
		"density": "comfortable",
		"itemsPerPage": 25,
		"language": "en",
		"layoutMode": "sidebar",
		"sidebarCollapsed": false,
		"theme": "system",
		"timeFormat": "HH:mm",
		"timezone": "America/New_York"
	}
}
```

### PUT /api/v1/settings/user

Update user UI settings (partial updates supported).

**Access:** All authenticated users

**Request Body:**

```json
{
	"appTheme": "ocean",
	"containerWidth": "full-width",
	"density": "compact",
	"theme": "dark"
}
```

**Response (200):**

```json
{
	"data": {
		"appTheme": "ocean",
		"containerWidth": "full-width",
		"dateFormat": "MM/DD/YYYY",
		"density": "compact",
		"itemsPerPage": 25,
		"language": "en",
		"layoutMode": "sidebar",
		"sidebarCollapsed": false,
		"theme": "dark",
		"timeFormat": "HH:mm",
		"timezone": "America/New_York"
	}
}
```

---

---

## Error Handling

### Common HTTP Status Codes

- `200` - Success
- `201` - Created
- `400` - Bad Request (validation errors)
- `401` - Unauthorized (authentication required)
- `403` - Forbidden (insufficient permissions)
- `404` - Not Found
- `429` - Too Many Requests (rate limited)
- `500` - Internal Server Error

### Error Response Examples

**Validation Error (400):**

```json
{
	"code": "VALIDATION_FAILED",
	"error": "Validation failed",
	"message": "Email is required"
}
```

**Authentication Error (401):**

```json
{
	"code": "AUTH_FAILED",
	"error": "Authentication failed",
	"message": "Invalid credentials"
}
```

**Authorization Error (403):**

```json
{
	"code": "FORBIDDEN",
	"error": "Insufficient permissions",
	"message": "You do not have permission to access this resource"
}
```

**Rate Limit Error (429):**

```json
{
	"code": "RATE_LIMIT_EXCEEDED",
	"error": "Too many requests",
	"message": "Rate limit exceeded. Please try again later."
}
```

---

### PUT /api/v1/users/me

Update own profile (cannot change role).

**Access:** All authenticated users

**Request Body:**

```json
{
	"email": "my@example.com",
	"username": "myusername"
}
```

**Response (200):**

```json
{
	"data": {
		"email": "my@example.com",
		"id": 1,
		"role": "ADMIN",
		"username": "myusername"
	}
}
```

---

## OAuth Authentication

### List Enabled OAuth Providers

**GET** `/auth/oauth/providers`

**Required Role:** None (public endpoint)

**Response (200):**

```json
{
	"data": {
		"providers": ["github", "google"]
	}
}
```

Returns the OAuth providers that somebody can sign in with now: those that are enabled and fully configured, on Settings > Authentication or in the config file.

---

### Initiate OAuth Login

**GET** `/auth/oauth/:provider`

**Required Role:** None (public endpoint)

**Path Parameters:**

- `provider` (string): OAuth provider name (e.g., `github`, `google`)

**Response (302):** a redirect to the provider's authorization page, for example `https://github.com/login/oauth/authorize?client_id=abc&state=xyz`. The response also sets a short-lived cookie that ties the sign-in to this browser.

Returns 404 if the provider is not enabled.

---

### OAuth Callback

**GET** `/auth/oauth/:provider/callback`

**Required Role:** None (public endpoint)

**Query Parameters:**

- `code` (string, optional): Authorization code from OAuth provider
- `error` (string, optional): Error message from OAuth provider
- `state` (string, optional): State parameter for CSRF protection

Handles the OAuth callback after the user authorizes with an external provider. Exchanges the authorization code for tokens, and signs in the account that provider profile created earlier or creates a new one. Normally it sets auth cookies and redirects to `/auth/callback`, a page that loads the signed-in user and opens the dashboard, or the change-password page if the account must change its password. An account with MFA goes to `/mfa-verify` first, without auth cookies. An existing account is never linked to a provider. Returns 400 with `AUTH_OAUTH_FAILED` if the code is missing, the exchange fails, the profile's email already has an account, or the profile is new while self-registration is off.

---

## User API Keys

### List API Keys

**GET** `/users/:id/api-keys`

**Required Role:** Authenticated user (own keys) or ADMIN+ (any user's keys)

**Path Parameters:**

- `id` (number, minimum: 1): User ID

**Response (200):**

```json
{
	"data": [
		{
			"createdAt": "2026-02-04T00:00:00.000Z",
			"createdBy": 1,
			"expiresAt": null,
			"id": 1,
			"isActive": true,
			"keyName": "Production API Key",
			"keyScope": "read",
			"lastUsedAt": "2026-02-04T00:00:00.000Z"
		}
	],
	"hasMore": false
}
```

Returns the API keys of a user (without the actual key or hash): those that still work, then expired ones, then revoked ones, each newest first. All that work are listed. Of the others it returns the newest 100, and `hasMore` is true when there are more.

---

### Create API Key

**POST** `/users/:id/api-keys`

**Required Role:** Authenticated user (own keys) or ADMIN+ (any user's keys)

**Path Parameters:**

- `id` (number, minimum: 1): User ID

**Request Body:**

```json
{
	"expiresAt": "2027-01-01T00:00:00Z",
	"keyName": "My API Key",
	"scope": "read"
}
```

| Field       | Type   | Required | Description                                   |
| ----------- | ------ | -------- | --------------------------------------------- |
| `keyName`   | string | Yes      | Key name (1-100 chars)                        |
| `scope`     | string | No       | `read`, `write`, or `admin` (default: `read`) |
| `expiresAt` | string | No       | ISO 8601 expiry date                          |

**Response (201):**

```json
{
	"data": {
		"apiKey": "a1b2c3d4e5f6...",
		"apiKeySecret": "x9y8z7w6v5u4t3s2...",
		"keyData": {
			"createdAt": "2026-02-04T00:00:00.000Z",
			"createdBy": 1,
			"expiresAt": "2027-01-01T00:00:00.000Z",
			"id": 1,
			"isActive": true,
			"keyName": "My API Key",
			"keyScope": "read",
			"lastUsedAt": null
		}
	}
}
```

The API key and secret are returned **only once** -- store them securely. Cannot create a key with scope higher than your role level: a VIEWER can create `read` keys, an OPERATOR or MANAGER also `write`, an ADMIN or SYSOP all three. Returns 409 when a key with this name still works, or when `apiKeys.maxPerUser` keys still work. An expired key counts toward neither, and creating a key with its name revokes it.

---

### Revoke API Key

**DELETE** `/users/:id/api-keys/:keyId`

**Required Role:** Authenticated user (own keys) or ADMIN+ (any user's keys)

**Path Parameters:**

- `id` (number, minimum: 1): User ID
- `keyId` (number, minimum: 1): API Key ID

**Response (200):**

```json
{
	"data": null
}
```

Soft-deactivates an API key. The key no longer authenticates requests.

---

## User Bulk Operations

### Bulk Delete Users

**POST** `/users/bulk-delete`

**Required Role:** ADMIN+

**Request Body:**

```json
{
	"ids": [2, 3, 4]
}
```

| Field | Type     | Required | Description                    |
| ----- | -------- | -------- | ------------------------------ |
| `ids` | number[] | Yes      | User IDs to delete (minimum 1) |

**Response (200):**

```json
{
	"data": {
		"failed": 1,
		"results": [
			{ "id": 2, "success": true },
			{
				"error": "Cannot delete user with equal or higher role level",
				"id": 3,
				"success": false
			}
		],
		"succeeded": 1,
		"total": 2
	}
}
```

Each user is processed individually with same authorization checks as single DELETE. Returns partial success results.

---

### Bulk Update User Roles

**PUT** `/users/bulk/roles`

**Required Role:** ADMIN+

**Request Body:**

```json
{
	"updates": [
		{ "id": 2, "role": "OPERATOR" },
		{ "id": 3, "role": "MANAGER" }
	]
}
```

**Response (200):**

```json
{
	"data": {
		"failed": 1,
		"results": [
			{ "id": 2, "success": true },
			{
				"error": "Cannot assign role equal to or higher than your own",
				"id": 3,
				"success": false
			}
		],
		"succeeded": 1,
		"total": 2
	}
}
```

Each update is processed individually. Cannot modify users with a role equal to or higher than your own.

---

## Workspaces

All workspace endpoints require authentication. Workspace ID is passed via the `X-Workspace-ID` request header.

### List Workspaces

**GET** `/workspaces`

**Required Role:** Authenticated user (any role)

Returns all workspaces the authenticated user is a member of. SYSOP users see all workspaces regardless of membership.

**Response (200):**

```json
{
	"data": [
		{
			"createdAt": "2026-01-10T08:00:00.000Z",
			"description": "Engineering team workspace",
			"id": 1,
			"isDefault": false,
			"name": "Engineering",
			"ownerId": 1,
			"ownerUsername": "admin",
			"settings": null,
			"slug": "engineering",
			"updatedAt": "2026-01-10T08:00:00.000Z"
		}
	],
	"limit": 20,
	"page": 1,
	"total": 1
}
```

---

### Get Workspace

**GET** `/workspaces/:id`

**Required Role:** Workspace member (any workspace role) or SYSOP

**Path Parameters:**

- `id` (number, minimum: 1): Workspace ID

**Response (200):**

```json
{
	"data": {
		"createdAt": "2026-01-10T08:00:00.000Z",
		"description": "Engineering team workspace",
		"id": 1,
		"isDefault": false,
		"name": "Engineering",
		"ownerId": 1,
		"ownerUsername": "admin",
		"settings": null,
		"slug": "engineering",
		"updatedAt": "2026-01-10T08:00:00.000Z"
	}
}
```

---

### Create Workspace

**POST** `/workspaces`

**Required Role:** Global ADMIN+

**Request Body:**

```json
{
	"description": "Design team workspace",
	"name": "Design",
	"slug": "design"
}
```

| Field         | Type   | Required | Description           |
| ------------- | ------ | -------- | --------------------- |
| `name`        | string | Yes      | Workspace name        |
| `slug`        | string | Yes      | Unique workspace slug |
| `description` | string | No       | Workspace description |

**Response (201):** Returns the created workspace. Triggers analytics event `workspace_created`.

---

### Update Workspace

**PUT** `/workspaces/:id`

**Required Role:** Workspace ADMIN, or a signed-in SYSOP session (a SYSOP's API key does not count as one)

**Request Body:**

```json
{
	"description": "Updated description",
	"name": "Engineering (Renamed)"
}
```

Slug cannot be changed via this endpoint.

`settings` replaces `branding`, `currency`, `defaultDashboardId` and `timezone` together, so send all
that should stay: one left out is cleared. Any other setting an app has stored there is kept, and
cannot be changed with this request. Without `settings`, none changes.

A new `settings.branding.logoFileId` must name a file of this workspace that the caller may read.
Returns 403 if they may not read it, and 404 if this workspace has no such file.

---

### Delete Workspace

**DELETE** `/workspaces/:id`

**Required Role:** Workspace ADMIN, or a signed-in SYSOP session (a SYSOP's API key does not count as one)

Soft-deletes a workspace (marks as deleted, preserves data).

---

### Get Workspace Logo

**GET** `/workspaces/:id/branding/logo`

**Required Role:** Workspace member (any workspace role) or SYSOP

Returns the PNG, JPEG, GIF or WebP image saved as the workspace's logo. No `X-Workspace-ID` header
is needed. Returns 404 when no logo is saved, or when the saved file was deleted, belongs to another
workspace or has any other format, SVG included.

---

### Get Workspace Members

**GET** `/workspaces/:id/members`

**Required Role:** Workspace member (any workspace role) or SYSOP

**Response (200):**

```json
{
	"data": [
		{
			"email": "admin@example.com",
			"joinedAt": "2026-01-10T08:00:00.000Z",
			"role": "ADMIN",
			"userId": 1,
			"username": "admin",
			"workspaceId": 1
		}
	]
}
```

---

### Add Workspace Member

**POST** `/workspaces/:id/members`

**Required Role:** Workspace ADMIN, or a signed-in SYSOP session (a SYSOP's API key does not count as one)

**Request Body:**

```json
{
	"role": "OPERATOR",
	"userId": 4
}
```

| Field    | Type   | Required | Description                                              |
| -------- | ------ | -------- | -------------------------------------------------------- |
| `userId` | number | Yes      | User ID to add                                           |
| `role`   | string | Yes      | Workspace role: `ADMIN`, `MANAGER`, `OPERATOR`, `VIEWER` |

**Response:** 201 Created. Returns 409 if user is already a member.

---

### Remove Workspace Member

**DELETE** `/workspaces/:id/members/:userId`

**Required Role:** Workspace ADMIN, or a signed-in SYSOP session (a SYSOP's API key does not count as one)

---

### Update Workspace Member Role

**PUT** `/workspaces/:id/members/:userId/role`

**Required Role:** Workspace ADMIN, or a signed-in SYSOP session (a SYSOP's API key does not count as one)

**Request Body:**

```json
{
	"role": "MANAGER"
}
```

---

### Bulk Add Workspace Members

**POST** `/workspaces/:id/members/bulk`

**Required Role:** Workspace ADMIN, or a signed-in SYSOP session (a SYSOP's API key does not count as one)

**Maximum Batch Size:** 100 items

**Request Body:**

```json
{
	"members": [
		{ "role": "OPERATOR", "userId": 4 },
		{ "role": "VIEWER", "userId": 5 }
	]
}
```

**Response (200):**

```json
{
	"data": {
		"failed": 1,
		"results": [
			{ "success": true, "userId": 4 },
			{ "error": "User is already a member", "success": false, "userId": 5 }
		],
		"succeeded": 1,
		"total": 2
	}
}
```

---

### Bulk Remove Workspace Members

**POST** `/workspaces/:id/members/bulk-delete`

**Required Role:** Workspace ADMIN, or a signed-in SYSOP session (a SYSOP's API key does not count as one)

**Maximum Batch Size:** 100 items

**Request Body:**

```json
{
	"userIds": [4, 99]
}
```

Returns partial success results in the same format as bulk add.

---

## Dashboard Management

### List Dashboards

**GET** `/dashboards/`

**Required Role:** Authenticated user (any role)

Returns all dashboards owned by the authenticated user (metadata only, no widgets).

---

### Get Dashboard

**GET** `/dashboards/:id`

**Required Role:** Authenticated user (must be owner)

Returns a dashboard with all its widget configurations.

**Response (200):**

```json
{
	"data": {
		"id": 1,
		"name": "My Dashboard",
		"widgets": [
			{
				"col": 0,
				"height": 2,
				"id": 1,
				"metricType": "cpu_usage",
				"row": 0,
				"title": "CPU Usage",
				"widgetType": "gauge",
				"width": 3
			}
		]
	}
}
```

---

### Create Dashboard

**POST** `/dashboards/`

**Required Role:** OPERATOR+

**Request Body:**

```json
{
	"name": "My Dashboard",
	"widgets": [
		{
			"col": 0,
			"height": 2,
			"metricType": "cpu_usage",
			"options": {},
			"refreshInterval": 30,
			"row": 0,
			"timeRange": "1h",
			"title": "CPU Usage",
			"widgetType": "gauge",
			"width": 3
		}
	]
}
```

| Field                       | Type    | Required | Description                        |
| --------------------------- | ------- | -------- | ---------------------------------- |
| `name`                      | string  | Yes      | Dashboard name (1-100 chars)       |
| `widgets`                   | array   | No       | Array of widget configurations     |
| `widgets[].title`           | string  | Yes      | Widget title (1-100 chars)         |
| `widgets[].widgetType`      | string  | Yes      | Widget type (see WIDGET_TYPES)     |
| `widgets[].metricType`      | string  | Yes      | Metric type (see METRIC_TYPES)     |
| `widgets[].row`             | integer | Yes      | Grid row position (>= 0)           |
| `widgets[].col`             | integer | Yes      | Grid column position (>= 0)        |
| `widgets[].width`           | integer | Yes      | Widget width (1-12)                |
| `widgets[].height`          | integer | Yes      | Widget height (>= 1)               |
| `widgets[].timeRange`       | string  | No       | Time range (see below)             |
| `widgets[].refreshInterval` | integer | No       | Refresh interval in seconds (>= 5) |
| `widgets[].options`         | object  | No       | Additional widget options          |

`timeRange` is `1h`, `6h`, `12h`, `24h`, `7d` or `30d`. Creating, updating and importing a dashboard answer HTTP 400 to
any other value.

**Response:** 201 Created with the dashboard data.

---

### Update Dashboard

**PUT** `/dashboards/:id`

**Required Role:** OPERATOR+ (must be owner)

Same body schema as Create. Providing widgets replaces all existing widgets.

---

### Delete Dashboard

**DELETE** `/dashboards/:id`

**Required Role:** OPERATOR+ (must be owner)

Deletes a dashboard and all its widgets.

---

### Share Dashboard

**POST** `/dashboards/:id/share`

**Required Role:** ADMIN+ (must be owner)

**Request Body:**

```json
{
	"expiresInDays": 30
}
```

| Field           | Type    | Required | Description                                   |
| --------------- | ------- | -------- | --------------------------------------------- |
| `expiresInDays` | integer | No       | Days until share expires (1-365, default: 30) |

**Response (200):**

```json
{
	"data": {
		"shareExpiresAt": "2026-03-05T10:00:00.000Z",
		"shareToken": "abc123..."
	}
}
```

Generates a share token for read-only access via `/dashboards/shared/:token`, or returns the existing one while its link
still works.

- **GET** `/dashboards/:id/share` -- Whether a working share link exists and when it expires; the token is not returned (ADMIN+, must be owner)
- **DELETE** `/dashboards/:id/share` -- Revoke the share link (ADMIN+, must be owner)

---

### Export Dashboard

**GET** `/dashboards/:id/export`

**Required Role:** Authenticated user (must be owner)

Returns a portable JSON structure that can be imported into another instance.

---

### View Shared Dashboard

**GET** `/dashboards/shared/:token`

**Required Role:** None (public endpoint)

Returns a shared dashboard with widgets if the token is valid and not expired.

---

### List Dashboard Templates

**GET** `/dashboards/templates`

**Required Role:** Authenticated user (any role)

Returns available dashboard templates for quick setup.

---

### Create Dashboard from Template

**POST** `/dashboards/from-template`

**Required Role:** OPERATOR+

**Request Body:**

```json
{
	"templateId": "system_overview"
}
```

**Response:** 201 Created with the dashboard data.

---

### Import Dashboard

**POST** `/dashboards/import`

**Required Role:** OPERATOR+

**Request Body:**

```json
{
	"name": "Imported Dashboard",
	"version": 1,
	"widgets": []
}
```

Validates the schema before creating the dashboard. Widget schema is the same as Create Dashboard.

---

## Files

All file endpoints use the `X-Workspace-ID` header to scope file operations to a workspace. SYSOP users bypass workspace scoping.

### Upload File

**POST** `/files/upload`

**Required Role:** Authenticated user (any role)

**Request Body:** `multipart/form-data` with a `file` field

**Response (201):**

```json
{
	"data": {
		"createdAt": "2026-02-01T12:00:00.000Z",
		"filename": "bb1c1d3d-cbc7-4d5d-a257-e00ed965602e.pdf",
		"id": 7,
		"mimeType": "application/pdf",
		"originalName": "report.pdf",
		"size": 245760,
		"thumbnailKey": null,
		"uploadedBy": 1,
		"workspaceId": 1
	}
}
```

---

### Download File

**GET** `/files/:id`

**Required Role:** The file's uploader or ADMIN+

Returns binary file content with appropriate `Content-Type` and `Content-Disposition` headers.

---

### Get File Metadata

**GET** `/files/:id/info`

**Required Role:** The file's uploader or ADMIN+

Returns metadata without downloading the file content.

---

### List Files

**GET** `/files/`

**Required Role:** Authenticated user (own files) or ADMIN+ (all files of the workspace)

**Query Parameters:**

| Parameter | Type   | Required | Description    |
| --------- | ------ | -------- | -------------- |
| `limit`   | number | No       | Max 100, min 1 |
| `page`    | number | No       | Min 1          |

**Response (200):**

```json
{
	"data": [
		{
			"createdAt": "2026-02-01T12:00:00.000Z",
			"filename": "bb1c1d3d-cbc7-4d5d-a257-e00ed965602e.pdf",
			"id": 7,
			"mimeType": "application/pdf",
			"originalName": "report.pdf",
			"size": 245760,
			"thumbnailKey": null,
			"uploadedBy": 1,
			"workspaceId": 1
		}
	],
	"limit": 20,
	"page": 1,
	"total": 15
}
```

---

### Delete File

**DELETE** `/files/:id`

**Required Role:** The file's uploader or ADMIN+

Soft-deletes a file (marks as deleted, preserves data).

---

## Tasks

Scheduled task management. All endpoints require ADMIN+ role.

### List Tasks

**GET** `/tasks/`

**Required Role:** ADMIN+

**Response (200):**

```json
{
	"data": [
		{
			"cronExpression": "5m",
			"description": "Runs the health checks that are turned on and warns of problems, as set under System Health.",
			"enabled": true,
			"lastExecution": {
				"completedAt": "2026-01-15T10:25:01.000Z",
				"durationMs": 1023,
				"error": null,
				"startedAt": "2026-01-15T10:25:00.000Z",
				"status": "completed"
			},
			"name": "health-check-execution",
			"title": "Health checks"
		}
	]
}
```

`title` and `description` are for people, and `name` is the key in the other task endpoints.

---

### Get Task History

**GET** `/tasks/:name/history`

**Required Role:** ADMIN+

Returns recent execution history for a specific task by name, including duration, status, and error messages.

---

### Trigger Task

**POST** `/tasks/:name/trigger`

**Required Role:** ADMIN+

Runs a scheduled task now, outside its interval, and answers when the run has ended. A task that fails still answers 200, with `status: "failed"` and the error message in `error`. Returns 404 if the task name is not registered, and 409 if a run of the task is in progress.

---

## Business Metrics

### Get Dashboard Stats

**GET** `/business-metrics/dashboard`

**Required Role:** OPERATOR+

**Query Parameters:**

| Parameter | Type   | Required | Description                          |
| --------- | ------ | -------- | ------------------------------------ |
| `days`    | number | No       | Lookback period (1-365, default: 30) |

**Response (200):**

```json
{
	"data": {
		"conversionRates": {
			"fileUploads": 42,
			"registrations": 8,
			"workspaceCreations": 5
		},
		"dailyActiveUsers": 12,
		"monthlyActiveUsers": 35,
		"topFeatures": [
			{ "count": 150, "eventName": "page_view" },
			{ "count": 42, "eventName": "file_uploaded" }
		],
		"totalEvents": 1250
	}
}
```

---

### Get Event Summary

**GET** `/business-metrics/events`

**Required Role:** OPERATOR+

**Query Parameters:**

| Parameter | Type   | Required | Description                          |
| --------- | ------ | -------- | ------------------------------------ |
| `days`    | number | No       | Lookback period (1-365, default: 30) |

Returns events grouped by category and name.

---

### Get User Activity

**GET** `/business-metrics/user-activity/:userId`

**Required Role:** ADMIN+

Returns activity metrics for a specific user including total events, breakdown by category, and recent events.

---

### Track Event

**POST** `/business-metrics/track`

**Required Role:** Authenticated user (any role)

**Request Body:**

```json
{
	"eventCategory": "feature_usage",
	"eventName": "page_view",
	"metadata": {}
}
```

| Field           | Type   | Required | Description                                          |
| --------------- | ------ | -------- | ---------------------------------------------------- |
| `eventCategory` | string | Yes      | One of: `user_action`, `conversion`, `feature_usage` |
| `eventName`     | string | Yes      | Event name (e.g., `page_view`, `login`)              |
| `metadata`      | object | No       | Additional event data                                |

The `userId` is automatically set from the authenticated user.

---

## Health Checks & Alerts

### Get Health Details

**GET** `/api/v1/health/details`

**Required Role:** OPERATOR+

Runs all health checks (database, memory, filesystem) and returns detailed results. Cached for 30 seconds.

**Response (200):**

```json
{
	"data": {
		"checks": [
			{
				"checkType": "database",
				"details": {
					"logCount": 4
				},
				"durationMs": 12,
				"status": "healthy"
			}
		],
		"databaseIntegrity": {
			"healthy": true,
			"lastCheckAt": "2026-01-15T14:30:00.000Z",
			"message": "ok",
			"mode": "quick"
		},
		"status": "healthy",
		"timestamp": "2026-01-15T14:30:00.000Z"
	}
}
```

---

### Get Health History

**GET** `/api/v1/health/history`

**Required Role:** ADMIN+

Returns recent health check history (last 50 entries) and all active (unresolved) alerts. Cached for 5 minutes.

---

### Run Specific Health Check

**POST** `/api/v1/health/checks/:checkName/run`

**Required Role:** ADMIN+

**Path Parameters:**

- `checkName` (string): `database`, `memory`, or `filesystem`

Manually triggers a specific health check and creates a log entry. Creates an alert if the check fails.

---

### Acknowledge Alert

**POST** `/api/v1/health/alerts/:id/acknowledge`

**Required Role:** ADMIN+

Marks a health alert as acknowledged by the current user.

---

### Resolve Alert

**POST** `/api/v1/health/alerts/:id/resolve`

**Required Role:** ADMIN+

Marks a health alert as resolved. Resolved alerts are removed from the active alerts view.

---

### Cleanup Stale Alerts

**POST** `/api/v1/health/alerts/cleanup`

**Required Role:** ADMIN+

Resolves alerts active longer than the configured `logRetentionDays`.

---

### Delete Old Health Logs

**DELETE** `/api/v1/health/logs`

**Required Role:** ADMIN+

Deletes health check logs older than the configured retention period (default: 30 days).

---

### Get Health Config

**GET** `/api/v1/health/config`

**Required Role:** ADMIN+

Returns health check configuration including thresholds, enabled checks, and log retention policy.

---

### Update Health Config

**PUT** `/api/v1/health/config`

**Required Role:** SYSOP

**Request Body:**

```json
{
	"enabled": {
		"database": true,
		"filesystem": false,
		"memory": true
	},
	"logRetentionDays": 60,
	"memoryHeapDegradedThreshold": 0.9,
	"memoryHeapUnhealthyThreshold": 0.97
}
```

All fields are optional. Threshold values are applied immediately without service restart.

---

## System Backup

### Get Backup Status

**GET** `/system/backup/status`

**Required Role:** SYSOP

Returns current backup status including last backup time, size, and available backup files. Cached for 5 minutes.

**Response (200):**

```json
{
	"data": {
		"backupCount": 1,
		"backups": [
			{
				"compressed": false,
				"encrypted": true,
				"filename": "your-app.2026-02-03T06-00-00.backup.db.enc",
				"sizeBytes": 2457600,
				"timestamp": "2026-02-03T06:00:00.000Z"
			}
		],
		"compress": false,
		"enabled": true,
		"encrypt": true,
		"intervalHours": 24,
		"lastBackup": {
			"compressed": false,
			"encrypted": true,
			"error": null,
			"sizeBytes": 2457600,
			"success": true,
			"timestamp": "2026-02-03T06:00:00.000Z"
		},
		"retentionDays": 30,
		"totalSizeBytes": 2457600
	}
}
```

---

### Trigger Backup

**POST** `/system/backup/trigger`

**Required Role:** SYSOP

Triggers an immediate database backup. Returns the backup path and size on success, or 500 if the backup fails.

---

### Restore from Backup

**POST** `/system/backup/restore`

**Required Role:** SYSOP only

**Request Body:**

```json
{
	"backupPath": "your-app.2026-04-23T02-00-00.backup.db.enc"
}
```

`backupPath` is the file name of a backup in the backup directory, not a path.

**This is a destructive operation** that replaces the current database. If the restore fails, the answer is 500 with the code `SERVER_RESTORE_FAILED`. Its `message` says why, whether the current database was left alone or put back, and which recovery copy to restore by hand if neither worked. For that, see [Exporting an encrypted or compressed backup](DEPLOYMENT.md#exporting-an-encrypted-or-compressed-backup).

---

## Settings - SMTP & Email

### Get SMTP Configuration

**GET** `/settings/smtp/config`

**Required Role:** SYSOP

Returns SMTP configuration. Not cached.

---

### Update SMTP Configuration

**PUT** `/settings/smtp/config`

**Required Role:** SYSOP

**Request Body:**

```json
{
	"fromAddress": "noreply@example.com",
	"fromName": "My App",
	"host": "smtp.gmail.com",
	"password": "app-password",
	"port": 587,
	"secure": true,
	"user": "myapp@gmail.com"
}
```

All fields are optional -- partial updates supported. Changes are logged in the audit trail.

---

### Send SMTP Test Email

**POST** `/settings/smtp/test`

**Required Role:** SYSOP

**Request Body:**

```json
{
	"message": "Custom message body",
	"subject": "Custom Subject",
	"testEmail": "test@example.com"
}
```

Returns 400 if SMTP is not configured or its stored password can't be decrypted, 500 if sending fails.

---

### Get Email Status

**GET** `/settings/email/status`

**Required Role:** ADMIN+

Returns whether SMTP is configured, can send emails, and last test result. Not cached. A stored
password that can't be decrypted counts as not configured.

---

## Settings - Authentication Security

### Get Auth Security Settings

**GET** `/settings/auth-security`

**Required Role:** ADMIN+

**Response (200):**

```json
{
	"data": {
		"authRateLimitEnabled": true,
		"authRateLimitEnabledInConfig": true,
		"authRateLimitMaxRequests": 10,
		"authRateLimitWindowMinutes": 15,
		"enableAccountLocking": true,
		"lockoutDurationMinutes": 15,
		"maxLoginAttempts": 5,
		"minPasswordAgeDays": 1,
		"passwordExpiryDays": 90,
		"passwordHistoryDepth": 5,
		"requirePasswordChange": true,
		"requireSpecialCharacter": true,
		"selfRegistrationEnabled": true
	}
}
```

---

### Update Auth Security Settings

**PUT** `/settings/auth-security`

**Required Role:** SYSOP

**Request Body:**

```json
{
	"enableAccountLocking": true,
	"lockoutDurationMinutes": 30,
	"maxLoginAttempts": 3,
	"minPasswordAgeDays": 0,
	"passwordExpiryDays": 60,
	"requirePasswordChange": false
}
```

All fields are optional. Changes are logged in the audit trail.

---

## Additional Endpoints

The following endpoints exist in the codebase but are not fully documented above. Refer to the OpenAPI spec at `/api/v1/docs/json` (development only) for complete details.

### Authentication

- **POST** `/api/v1/auth/verify-email` -- Verify email address with token
- **GET** `/api/v1/auth/registration-status` -- Check if self-registration is enabled and read effective public password-policy flags (public)
- **GET** `/api/v1/auth/security-health` -- Security health overview (ADMIN+)
- **POST** `/api/v1/auth/confirm-email-change` -- Confirm a new email address with the token sent to it; ends all
  sessions of the account (public)
- **GET** `/api/v1/auth/demo-accounts` -- Demo sign-ins, in development only; answers 403 in production (public)

### Two-Step Sign-In (MFA)

[POST /api/v1/auth/mfa/verify](#post-apiv1authmfaverify) is described above. The others:

- **GET** `/api/v1/auth/mfa/status` -- Whether MFA is on for your account
- **POST** `/api/v1/auth/mfa/setup` -- Start the setup (requires current password)
- **POST** `/api/v1/auth/mfa/verify-setup` -- Finish the setup with a code from the app
- **POST** `/api/v1/auth/mfa/verify-recovery` -- Sign in with a recovery code instead of a code from the app; each works once
- **POST** `/api/v1/auth/mfa/disable` -- Turn MFA off (requires a code)
- **POST** `/api/v1/auth/mfa/recovery-codes` -- Replace the recovery codes (requires a code); the old ones stop working

### User Profile

- **PUT** `/api/v1/users/me` -- Update own profile (username, email)
- **PUT** `/api/v1/users/me/password` -- Change own password (requires current password)
- **POST** `/api/v1/users/me/email-change` -- Request a new email address (requires current password); it takes effect
  once the link sent to it is confirmed
- **GET** `/api/v1/users/check-username/:username` -- Check username availability

### User Administration

- **POST** `/api/v1/users/:id/unlock` -- Unlock a locked account (ADMIN+)
- **POST** `/api/v1/users/:id/resend-verification` -- Send a new email verification link (ADMIN+)
- **POST** `/api/v1/users/:id/reset-password` -- Reset another user's password (ADMIN+; a SYSOP's only by a SYSOP)
- **POST** `/api/v1/users/:id/impersonate` -- Act as another user (SYSOP)
- **POST** `/api/v1/users/impersonate/stop` -- Go back to your own account

### Notifications

- **PUT** `/api/v1/notifications/read-all` -- Mark all notifications as read
- **GET** `/api/v1/notifications/preferences` -- Get notification preferences
- **PUT** `/api/v1/notifications/preferences` -- Update notification preferences
- **GET** `/api/v1/notifications/retention-policy` -- After how many days deleted notifications are removed (ADMIN+)

### Settings

- **GET** `/api/v1/settings/app/features` -- Get application feature flags (any authenticated user)
- **GET** `/api/v1/settings/runtime-config` -- Effective startup configuration, with secrets redacted (SYSOP)
- **GET** `/api/v1/settings/oauth-providers` -- OAuth provider settings (SYSOP)
- **PATCH** `/api/v1/settings/oauth-providers/:provider` -- Update `enabled`, `clientId`, `clientSecret` or
  `callbackUrlOverride` of a provider (SYSOP)
- **POST** `/api/v1/settings/oauth-providers/:provider/test` -- Check whether a provider can be reached (SYSOP)
- **POST** `/api/v1/settings/auth-security/rotate-backup-key` -- Re-encrypt all backups under the current key (SYSOP)

### Tasks

- **PATCH** `/api/v1/tasks/:name` -- Turn a task on or off, or change its interval (ADMIN+)

### Bugs

- **POST** `/api/v1/bugs` -- Submit a bug report or feature request (any authenticated user)
- **GET** `/api/v1/bugs` -- List bug reports, newest first, paginated (ADMIN+). Optional
  `status`, `kind` (`bug` \| `feature`), and free-text `search` over the description. Every filter
  is applied in SQL, so the returned total counts the filtered set rather than the whole inbox.
  Superseded reports are left out unless `includeSuperseded` is set.
- **GET** `/api/v1/bugs/:id` -- Read one report (its reporter or ADMIN+)
- **PATCH** `/api/v1/bugs/:id` -- Update a report's triage status (ADMIN+); writes a
  `bug.status.updated` audit entry
- **PUT** `/api/v1/bugs/:id/superseded-by` -- Set the report that replaces this one with `reportId`, or remove the link
  with `null` (its reporter or ADMIN+)

### Other

- **GET** `/api/v1/onboarding/status` -- Onboarding progress
- **POST** `/api/v1/onboarding/complete` and `/api/v1/onboarding/reset` -- Complete or restart the onboarding (ADMIN+)
- `/api/v1/database-admin` -- Database administration endpoints (SYSOP); see [ADMIN_DB.md](ADMIN_DB.md)

---

**For more detailed examples and frontend integration patterns, see:**

- [Developer Guide](DEVELOPMENT.md)
- [Security Guide](SECURITY.md)
- [RBAC Documentation](RBAC.md)
