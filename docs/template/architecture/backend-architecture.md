# Backend Architecture

Elysia-based REST API running on Bun with a plugin-oriented middleware stack.

## Plugin Chain

Plugins register in order and run as an onion-model middleware stack:

```mermaid
graph LR
    req["Request"] --> cip["clientIp"]
    cip --> rid["requestId"]
    rid --> log["logger"]
    log --> cors["cors"]
    cors --> sec["securityHeaders"]
    sec --> auth["authPlugin<br/>(derive user)"]
    auth --> pcg["passwordChangeGuard"]
    pcg --> csrf["csrf"]
    csrf --> rl["rateLimit"]
    rl --> arl["authRateLimit"]
    arl --> ws["workspacePlugin<br/>(derive workspace)"]
    ws --> aud["auditPlugin"]
    aud --> handler["Route Handler"]
    handler --> svc["Service Layer"]
    svc --> db["Database"]
```

## Service Layer

Route modules are split by feature domain. Each one delegates to a dedicated service, and services are the only layer that touches the database.

```mermaid
graph TB
    subgraph "Routes (backend/src/routes/)"
        r_auth["auth-login, auth-me,<br/>auth-oauth, auth-refresh,<br/>auth-password-reset, auth-register,<br/>auth-utils"]
        r_users["users-crud, users-bulk,<br/>users-profile, users-api-keys"]
        r_ws_routes["workspaces-crud,<br/>workspaces-members,<br/>workspaces-members-bulk"]
        r_notif["notifications-crud,<br/>notifications-preferences-broadcast"]
        r_dash["dashboards-crud,<br/>dashboards-share-export,<br/>dashboards-templates-import"]
        r_settings["settings-general,<br/>settings-auth-security,<br/>settings-smtp, settings-user,<br/>settings-app-features"]
        r_system["system-dashboard,<br/>system-metrics, system-backup"]
        r_health["health-checks,<br/>health-alerts-config"]
        r_audit["audit"]
        r_tasks["tasks"]
        r_files["files"]
        r_bm["businessmetrics"]
        r_ws["ws, ws-broadcast"]
    end

    subgraph Services
        s_auth["authService"]
        s_users["userService"]
        s_ws_svc["workspaceService"]
        s_notif["notificationService"]
        s_dash["dashboardService"]
        s_settings["settingsService"]
        s_metrics["metricsService"]
        s_health["healthService"]
        s_audit["auditService"]
        s_sched["schedulerService"]
        s_files["fileService"]
        s_bm["businessMetricsService"]
        s_oauth["oauthService"]
        s_email["emailService"]
        s_apikey["apiKeyService"]
        s_smtp["smtpService"]
    end

    r_auth --> s_auth
    r_auth --> s_oauth
    r_users --> s_users
    r_users --> s_apikey
    r_ws_routes --> s_ws_svc
    r_notif --> s_notif
    r_dash --> s_dash
    r_settings --> s_settings
    r_settings --> s_smtp
    r_system --> s_metrics
    r_health --> s_health
    r_audit --> s_audit
    r_tasks --> s_sched
    r_files --> s_files
    r_bm --> s_bm

    subgraph Database
        drizzle["Drizzle ORM<br/>(bun:sqlite)"]
    end

    s_auth --> drizzle
    s_users --> drizzle
    s_ws_svc --> drizzle
    s_notif --> drizzle
    s_dash --> drizzle
    s_settings --> drizzle
    s_metrics --> drizzle
    s_health --> drizzle
    s_audit --> drizzle
    s_sched --> drizzle
    s_files --> drizzle
    s_bm --> drizzle
    s_apikey --> drizzle
    s_smtp --> drizzle
```

## Authentication Flow

```mermaid
sequenceDiagram
    participant C as Client
    participant A as Auth Routes
    participant S as AuthService
    participant D as Database

    Note over C,D: Login
    C->>A: POST /auth/login {username, password}
    A->>S: login(username, password)
    S->>D: Find user by username
    D-->>S: User record
    S->>S: Verify bcrypt hash
    S->>S: Generate JWT pair (access + refresh)
    S->>D: Insert refresh_sessions row (new family)
    S-->>A: User + tokens
    A-->>C: Set-Cookie: spernakit_auth, spernakit_refresh

    Note over C,D: Authenticated Request
    C->>A: GET /api/v1/users (Cookie: authToken=...)
    Note over A: authPlugin extracts JWT from cookie
    A->>S: verifyAccessToken(token)
    S-->>A: {id, username, role}

    Note over C,D: Token Refresh
    C->>A: POST /auth/refresh (Cookie: refreshToken=...)
    A->>S: refreshTokens(refreshToken)
    S->>D: Find refresh_sessions row by token hash
    S->>S: Issue new JWT pair (token rotation)
    S->>D: Mark row rotated, insert successor in same family
    S-->>A: New tokens
    A-->>C: Set-Cookie: spernakit_auth, spernakit_refresh
```

> **Note:** Cookie names `spernakit_auth` and `spernakit_refresh` are the example config's values for `security.authCookieName` and `security.refreshCookieName`. Applications set these in their `config/<slug>.json`.

## WebSocket Protocol

Each open socket is a tracked connection with its own set of channels. There are no shared
topics: a channel broadcast (a user's or a workspace's) walks the tracked connections and sends
only to those that hold the channel and are still entitled to it. An admin broadcast holds no
channel: it goes to every tracked connection whose user is ADMIN or above at that moment.

```mermaid
sequenceDiagram
    participant C as Client
    participant W as WS Handler
    participant T as Tracked connection
    participant E as Entitlements

    C->>W: Upgrade (Cookie: spernakit_auth)
    W->>W: Authenticate from cookie
    W->>T: Track connection, channels {user:{userId}}
    W-->>C: {type: connected, data: {userId, channels}}

    loop Heartbeat
        C->>W: {type: ping}
        W-->>C: {type: pong}
    end

    C->>W: {type: subscribe, channel: workspace:5}
    W->>E: Current role and membership allow workspace:5?
    E-->>W: Allowed
    W->>T: Add workspace:5
    W-->>C: {type: subscribed, channel: workspace:5}

    Note over T: Server event triggers a workspace:5 broadcast
    T->>E: Still entitled to workspace:5?
    E-->>T: Allowed
    T-->>C: {type: workspace-updated, channel: workspace:5, data: {...}}

    C->>W: Connection close
    W->>T: Untrack connection, clear rate limits
```

A denied subscribe gets `{type: error, data: "Not authorized for channel"}`. If the entitlement
read fails, the subscribe is refused and a broadcast is withheld for that connection, but the
channel is only dropped when a later check confirms a denial. A connection whose account is
deleted or locked is closed with `4403` (`WS_CLOSE_AUTHORIZATION_CHANGED`), and the frontend
stops reconnecting until the user signs in again.
