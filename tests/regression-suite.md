# Regression suite

These are the flows that must never break. `bun run test:regression-suite` runs every case in the
full gate against an isolated copy of the app, each on a fresh copy of the seeded database, and
any failing case fails the gate. Keep five to ten cases, numbered from TC-001 with no gaps. To drop
a flow, delete its entry so review sees it. A commented-out case is refused.

Each case is a `## TC-NNN: title` heading followed by one fenced `tc` block. The block is the
executable contract; write the prose around it for people. The steps, and the rules the parser
holds them to, are documented in `scripts/lib/regression/suite.ts`. In short: `goto`, `signIn`,
`click`, `press` (Enter or Space), `fill`, `expectUrl` (a path, optionally with the exact query),
`expectText`, `expectSelector`, `expectValue` (a control's live value) and `restartBackend`;
selectors by
`testId` or by ARIA `role` and `name`, never CSS; same-origin paths only; at least one expect step
per case; and `${runId}` in a value or expected text for this run's unique id.

This file is about what must keep working. The natural-language catalog of how to test the app,
`.aidd/testing-scenarios.md`, stays local with the rest of aidd's files.

## TC-001: Signing in reaches the dashboard

Role: SYSOP. If this fails, nobody can use the app.

```tc
{
	"role": "SYSOP",
	"steps": [{ "goto": "/login" }, { "signIn": true }, { "expectUrl": "/dashboard" }]
}
```

## TC-002: The dashboard renders for a signed-in user

Role: SYSOP. The landing page loads its own content, not just the layout around it.

```tc
{
	"role": "SYSOP",
	"steps": [
		{ "signIn": true },
		{ "goto": "/dashboard" },
		{ "expectText": "Overview of your application" }
	]
}
```

## TC-003: A workspace can be created

Role: SYSOP. Creating the template's core entity works end to end.

```tc
{
	"role": "SYSOP",
	"steps": [
		{ "signIn": true },
		{ "goto": "/workspaces" },
		{ "click": { "name": "Create Workspace", "role": "button" } },
		{ "fill": { "name": "Name", "role": "textbox" }, "value": "rs-create-${runId}" },
		{ "click": { "name": "Create", "role": "button" } },
		{ "expectText": "rs-create-${runId}" }
	]
}
```

## TC-004: A created workspace survives a backend restart

Role: SYSOP. What was saved is still there after the server restarts, so it was written to the
database rather than held in memory.

```tc
{
	"role": "SYSOP",
	"steps": [
		{ "signIn": true },
		{ "goto": "/workspaces" },
		{ "click": { "name": "Create Workspace", "role": "button" } },
		{ "fill": { "name": "Name", "role": "textbox" }, "value": "rs-keep-${runId}" },
		{ "click": { "name": "Create", "role": "button" } },
		{ "expectText": "rs-keep-${runId}" },
		{ "restartBackend": true },
		{ "goto": "/workspaces" },
		{ "expectText": "rs-keep-${runId}" }
	]
}
```

## TC-005: Signed-out visitors are sent to sign in

Role: SYSOP (not used: this case never signs in). A protected page redirects to the login page.

```tc
{
	"role": "SYSOP",
	"steps": [{ "goto": "/dashboard" }, { "expectUrl": "/login" }]
}
```

## TC-006: Choosing an ERD table opens it in Schema

Role: SYSOP. In Settings > Database > ERD, choosing a table opens Schema with that table, by
pointer from no selection and by keyboard from another table's selection. An unrelated query
parameter survives, and the Data panel's page does not.

```tc
{
	"role": "SYSOP",
	"steps": [
		{ "signIn": true },
		{ "goto": "/settings/database?panel=erd&keep=1" },
		{ "click": { "name": "View table users", "role": "button" } },
		{ "expectUrl": "/settings/database?table=users&keep=1" },
		{ "expectText": "Columns: users" },
		{ "goto": "/settings/database?panel=erd&table=workspaces&dataPage=2&keep=1" },
		{ "press": { "name": "View table users", "role": "button" }, "key": "Enter" },
		{ "expectUrl": "/settings/database?table=users&keep=1" },
		{ "expectText": "Columns: users" }
	]
}
```

## TC-007: System Health saves its numbers only on Save

Role: SYSOP. Typing into Log Retention, first `1` and then `14`, stores nothing: after a second
page load the saved 30 is still there. Leaving with the typed value asks first: Cancel stays on the
page with the 14, and Leave without saving leaves. Saving 14 with the Save button stores it. A memory degraded
threshold above the unhealthy one is refused with its message and stores nothing. The visit to the
dashboard between the typing and the reload gives any write the typing sent time to land, so a
page that saved while the operator typed is caught reading `1` or `14`.

```tc
{
	"role": "SYSOP",
	"steps": [
		{ "signIn": true },
		{ "goto": "/settings/system-health" },
		{ "fill": { "name": "Log Retention (Days)", "role": "spinbutton" }, "value": "1" },
		{ "fill": { "name": "Log Retention (Days)", "role": "spinbutton" }, "value": "14" },
		{ "click": { "name": "Home", "role": "link" } },
		{ "expectText": "You have unsaved changes." },
		{ "click": { "name": "Cancel", "role": "button" } },
		{ "expectValue": { "name": "Log Retention (Days)", "role": "spinbutton" }, "value": "14" },
		{ "click": { "name": "Home", "role": "link" } },
		{ "click": { "name": "Leave without saving", "role": "button" } },
		{ "expectUrl": "/dashboard" },
		{ "goto": "/settings/system-health" },
		{ "expectValue": { "name": "Log Retention (Days)", "role": "spinbutton" }, "value": "30" },
		{ "fill": { "name": "Log Retention (Days)", "role": "spinbutton" }, "value": "14" },
		{ "click": { "name": "Save Health Configuration", "role": "button" } },
		{ "expectText": "Health configuration saved" },
		{ "goto": "/settings/system-health" },
		{ "expectValue": { "name": "Log Retention (Days)", "role": "spinbutton" }, "value": "14" },
		{ "fill": { "name": "Memory Degraded Threshold (%)", "role": "spinbutton" }, "value": "96" },
		{ "click": { "name": "Save Health Configuration", "role": "button" } },
		{ "expectText": "Memory degraded threshold must be less than the unhealthy threshold." },
		{ "fill": { "name": "Memory Degraded Threshold (%)", "role": "spinbutton" }, "value": "85" },
		{ "goto": "/settings/system-health" },
		{ "expectValue": { "name": "Memory Degraded Threshold (%)", "role": "spinbutton" }, "value": "85" }
	]
}
```

## TC-008: A half-filled workspace form asks before it closes

Role: SYSOP. Cancel on a typed name asks first: Keep editing returns to the form with the name still
in it, and Create then saves it. A form with nothing typed closes without a question, so the page's
own button can open it again.

```tc
{
	"role": "SYSOP",
	"steps": [
		{ "signIn": true },
		{ "goto": "/workspaces" },
		{ "click": { "name": "Create Workspace", "role": "button" } },
		{ "expectSelector": { "name": "Name", "role": "textbox" } },
		{ "click": { "name": "Cancel", "role": "button" } },
		{ "click": { "name": "Create Workspace", "role": "button" } },
		{ "fill": { "name": "Name", "role": "textbox" }, "value": "rs-draft-${runId}" },
		{ "click": { "name": "Cancel", "role": "button" } },
		{ "expectText": "What you typed has not been saved." },
		{ "click": { "name": "Keep editing", "role": "button" } },
		{ "expectValue": { "name": "Name", "role": "textbox" }, "value": "rs-draft-${runId}" },
		{ "click": { "name": "Create", "role": "button" } },
		{ "expectText": "rs-draft-${runId}" }
	]
}
```

## TC-009: A wrong password says so on the sign-in page

Role: SYSOP (not used: this case never gets in). The page stays where it is and names what is wrong,
without saying whether the account exists.

```tc
{
	"role": "SYSOP",
	"steps": [
		{ "goto": "/login" },
		{ "fill": { "name": "Username", "role": "textbox" }, "value": "sysop" },
		{ "fill": { "testId": "login-password" }, "value": "not-the-password" },
		{ "click": { "name": "Sign in", "role": "button" } },
		{ "expectText": "Invalid username or password" },
		{ "expectUrl": "/login" }
	]
}
```
