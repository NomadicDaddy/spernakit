# Settings Guide

This guide covers all settings pages available in the Spernakit admin interface at `/settings`.

Settings are organized into tabs in a horizontal navigation bar. The whole area needs the ADMIN role. Tabs that
need SYSOP are hidden from everybody else.

---

## Application

**Route:** `/settings/application`
**Required Role:** ADMIN or higher

Choose what appears in the navigation and the layout new users start with. Every change applies at once; there is
no Save button. The application's name and description are not set here. They come from the config file.

### Interface Features

One switch for each item: Workspaces, Files, Custom Dashboards, Analytics (authorized users only), Notifications,
Onboarding (admin users only) and the bug report button in the header. A change applies to all users.

### Default Layout

Sidebar or Top Bar for new users. Users can choose their own under Profile > Preferences.

---

## Authentication

**Route:** `/settings/authentication`
**Required Role:** SYSOP only

The first four groups below share one form with **Save** and **Discard**. The other groups save on their own.

### Account Lockout

| Field                      | Range  | Default | Description                                |
| -------------------------- | ------ | ------- | ------------------------------------------ |
| Enable account lockout     | Toggle | On      | Lock accounts after repeated failed logins |
| Max Failed Login Attempts  | 1-100  | 11      | Failed attempts before the account locks   |
| Lockout Duration (minutes) | 1-1440 | 15      | How long the account stays locked          |

The two numbers appear only while account lockout is on.

### Password Policy

| Field                                  | Range  | Default | Description                                               |
| -------------------------------------- | ------ | ------- | --------------------------------------------------------- |
| Password Expiry (days)                 | 0-365  | 0       | Days until a password expires (0 = never)                 |
| Password History Depth                 | 0-100  | 5       | How many earlier passwords can't be reused (0 = no check) |
| Minimum Password Age (days)            | 0-365  | 1       | Days before a password can be changed again (0 = anytime) |
| Require password change on first login | Toggle | Off     | Force a new password at the first login                   |
| Require special character in passwords | Toggle | On      | Passwords need at least one special character             |

### Self-Registration

**Allow self-registration** (default: on) lets visitors create their own accounts. When it is off, the registration
page is disabled and only admins can create accounts.

### Auth Rate Limiting

Limits login, registration and password reset requests from one IP address.

| Field                     | Range  | Default | Description                      |
| ------------------------- | ------ | ------- | -------------------------------- |
| Enable auth rate limiting | Toggle | On      | Turns the limit on or off        |
| Max Requests per Window   | 1-1000 | 10      | Requests one IP address may make |
| Window (minutes)          | 1-1440 | 15      | Length of the rolling window     |

It works only while `rateLimit.authEnabled` is `true` in the config file; the page says so when it is not.

### OAuth / SSO Providers

For each provider: a switch, the client ID, the client secret and an optional callback URL. A field is saved when you
leave it. Of a stored secret, only the last four characters are shown. **Test Connection** checks whether an enabled
provider can be reached.

### Backup Encryption Key Rotation

**Re-encrypt backups under current key** rewrites every backup file with the current key, after a confirmation. First
set the old key as `security.backupEncryptionKeyPrevious` and the new one as `security.backupEncryptionKey` in the
config, and restart the app. [DEVELOPMENT.md](DEVELOPMENT.md) has the full procedure under Key Rotation.

### Security Health

Lists the accounts that don't meet the security rules, with the issues of each.

---

## Users

**Route:** `/settings/users`
**Required Role:** ADMIN or higher

Manage all system users with a searchable, paginated data table.

### User Table Columns

| Column     | Description                                             |
| ---------- | ------------------------------------------------------- |
| Username   | User's login name                                       |
| Email      | Email address                                           |
| Role       | Assigned role (SYSOP, ADMIN, MANAGER, OPERATOR, VIEWER) |
| Status     | Active, the number of failed logins, or Locked          |
| Created    | Account creation date                                   |
| Last Login | Most recent login timestamp                             |
| Actions    | Menu with the actions listed under Row Actions          |

### Filtering

- **Search:** Filter by username or email (text input)
- **Role filter:** Show only users with a specific role (dropdown)

Both filters reset pagination to page 1.

### Several Users at Once

Select rows to get **Change Role** and **Delete Selected** for all of them.

### Creating a User

Click the **Create User** button. Required fields:

| Field    | Requirements                                                                                                         |
| -------- | -------------------------------------------------------------------------------------------------------------------- |
| Username | Unique, required                                                                                                     |
| Email    | Valid email, required                                                                                                |
| Password | At least 8 characters, with a lowercase letter, an uppercase letter and a number, and by default a special character |
| Role     | Select from the 5-tier hierarchy                                                                                     |

### Row Actions

| Action                    | Shown                                                                      |
| ------------------------- | -------------------------------------------------------------------------- |
| Edit                      | Always                                                                     |
| Impersonate               | To a SYSOP, for every account but their own                                |
| Reset Password            | For every account but your own                                             |
| Resend Verification Email | When the address isn't verified and the user's role is lower than your own |
| Unlock Account            | When the account is locked                                                 |
| Delete                    | Always; asks for confirmation                                              |

---

## Roles

**Route:** `/settings/roles`
**Required Role:** ADMIN or higher

Read-only reference page displaying the 5-tier role hierarchy and current user distribution.

### Role Hierarchy

```
SYSOP (Level 5) > ADMIN (Level 4) > MANAGER (Level 3) > OPERATOR (Level 2) > VIEWER (Level 1)
```

Each higher role inherits all permissions from lower roles.

### Role Details

| Role     | Scope          | Key Permissions                                                           |
| -------- | -------------- | ------------------------------------------------------------------------- |
| SYSOP    | Full system    | Cross-workspace visibility, system configuration, all audit logs          |
| ADMIN    | Workspace-wide | User management, app settings, audit logs, workspace management           |
| MANAGER  | Team-level     | Workspace member management, role assignment within workspace             |
| OPERATOR | Task-level     | Create/edit records, file uploads, view health details                    |
| VIEWER   | Read-only      | Dashboard access, own notifications, profile updates, read workspace data |

Each role card shows the current count of users assigned to that role.

---

## Notifications

**Route:** `/settings/notifications`
**Required Role:** ADMIN or higher

Settings for all users. Everybody sets their own preferences under Profile > Preferences. A change applies at once.

### Notification Delivery

| Switch              | Default | Description                                         |
| ------------------- | ------- | --------------------------------------------------- |
| Email notifications | On      | Send notification emails to users                   |
| Push notifications  | On      | Show notifications at once over the live connection |
| System alerts       | On      | Send alerts for health, tasks and errors            |

**Send Broadcast** sends one message to users, with a title, a text and a type (Info, Warning, Error or Success).

### Notification Retention

Read-only. Shows after how many days deleted notifications are removed for good (default: 30). Read notifications are
not removed automatically.

### Default Preferences

What new users start with, until they change it: email notifications, push notifications, security alerts and system
alerts are on, marketing emails are off.

---

## Email

**Route:** `/settings/email`
**Required Role:** SYSOP only

Configure SMTP email delivery and verify it works with a test email.

### Status Card

Displays the current SMTP configuration status and the result of the last test email (success/failed with timestamp).

### SMTP Configuration

| Field         | Required | Description                                   |
| ------------- | -------- | --------------------------------------------- |
| SMTP Host     | Yes      | Mail server hostname (e.g., `smtp.gmail.com`) |
| SMTP Port     | Yes      | Mail server port (range: 1-65535)             |
| Use SSL/TLS   | No       | Toggle encryption (enable for port 465)       |
| SMTP Username | Yes      | Authentication username                       |
| SMTP Password | Yes      | Authentication password (stored encrypted)    |
| From Email    | Yes      | Sender email address                          |
| From Name     | No       | Sender display name                           |

### Test Email

After configuring SMTP, send a test email to verify delivery:

| Field           | Required | Description            |
| --------------- | -------- | ---------------------- |
| Recipient Email | Yes      | Where to send the test |
| Subject         | No       | Custom subject line    |
| Message         | No       | Custom message body    |

The test form is disabled until SMTP is configured. All configuration changes are recorded in the audit trail.

---

## System Health

**Route:** `/settings/system-health`
**Required Role:** ADMIN or higher; saving the configuration needs SYSOP

Monitor system health, run checks, handle alerts and set thresholds. **Refresh** at the top updates everything.

### Health Checks

The database, disk, filesystem and memory checks with their last result. **Run** starts one check at once.

### Active Alerts

Alerts that aren't resolved yet. Each can be acknowledged and resolved.

### Health Check Configuration

| Field                                   | Range  | Description                                                             |
| --------------------------------------- | ------ | ----------------------------------------------------------------------- |
| Memory Degraded Threshold (%)           | 0-100  | Share of the memory limit in use above which memory counts as degraded  |
| Memory Unhealthy Threshold (%)          | 0-100  | Share of the memory limit in use above which memory counts as unhealthy |
| Disk Free-Space Degraded Threshold (%)  | 0-100  | Free disk space below which the disk counts as degraded                 |
| Disk Free-Space Unhealthy Threshold (%) | 0-100  | Free disk space below which the disk counts as unhealthy                |
| Log Retention (Days)                    | 1-3650 | Older health check logs are deleted automatically                       |
| Alerting                                | Toggle | When it is off, checks still run but raise no alerts                    |
| Alert Threshold                         | Choice | Raise an alert from "Degraded" on, or only for "Unhealthy"              |
| Enabled Checks                          | Toggle | One switch for each check                                               |

### Cleanup Actions

| Action               | Description                                                                |
| -------------------- | -------------------------------------------------------------------------- |
| Cleanup Old Logs     | Deletes health check logs older than the log retention                     |
| Resolve Stale Alerts | Marks alerts as resolved that have been open longer than the log retention |

### History and Trends

The page also shows the recent check history, a timeline, Core Web Vitals of the last 24 hours (measured in production
builds only), and charts of CPU and memory usage.

---

## Backup

**Route:** `/settings/backup`
**Required Role:** SYSOP only

Create database backups and restore from them. Three cards show the latest backup, the number of restore points and
their total size.

### Create Backup

**Create Backup** makes a new backup of the database. The `database-backup` task makes them on a schedule, too.

### Backup List

Search by file name, and sort by file name, creation time or size.

| Column   | Description                       |
| -------- | --------------------------------- |
| Filename | Backup file name with timestamp   |
| Created  | Date and time the backup was made |
| Size     | Backup file size                  |
| Actions  | Menu with **Restore this backup** |

**Restore this backup** replaces the current database after a confirmation. If it fails, the page says what
is known: that the restore failed, or that its result is unknown.

There is no download here. To take a copy off the server, use `bun run db:backup:export`; see
[DEPLOYMENT.md](DEPLOYMENT.md).

---

## Scheduled Tasks

**Route:** `/settings/scheduled-tasks`
**Required Role:** ADMIN or higher

View and manage background scheduled tasks.

### Task List

The table has one row per registered task.

| Field    | Description                                       |
| -------- | ------------------------------------------------- |
| Task     | Title, and a sentence on what a run does          |
| Enabled  | Switch that turns future scheduled runs on or off |
| Schedule | Editable interval, shown as "Every 6 hours"       |
| Last Run | Timestamp of most recent execution                |
| Duration | Execution time in milliseconds                    |
| Status   | Result of the most recent run, or "Not run yet"   |

The search finds a task by its title, its sentence or its internal name. The internal name is what the
API, the logs and the audit log use, and an opened history shows it. **Audit log retention cleanup**, for
example, is `audit-log-archive` there: it deletes audit records older than the retention window
(`retention.auditLogsDays`; 0 keeps them all) and creates no archive.

The Schedule field is an interval, not a calendar cron expression. To change it, enter a number and a
unit (`s`, `m`, `h` or `d`), such as `30m`, `6h` or `1d`. The API field is still named
`cronExpression`. The API takes the same intervals, also in milliseconds (`1500ms`), with a unit and at most
20 characters.

An app gives each of its own tasks a `title` and a `description` in
`backend/src/services/scheduler/schedulerTaskDefinitions.ts`. The sentence says what a run does and what
it deletes, and changes together with the task's code.

### Actions

| Action       | Description                                                                           |
| ------------ | ------------------------------------------------------------------------------------- |
| Run now      | Confirm an immediate run of the task                                                  |
| View history | Expand the task row to see up to 20 runs with status, duration, error, and start time |

A failed backup or vacuum, and a database check that finds damage, appear as a failed run with the error
in the expanded row.

A task runs once at a time: **Run now** on a task that is running is refused. Of a task that runs every
minute or more often, only the newest successful run and the newest 1,000 failed ones are kept.

---

## Audit Logs

**Route:** `/settings/audit-logs`
**Required Role:** SYSOP sees all logs; ADMIN sees workspace-scoped logs

Search and review all system activity logs for security auditing and troubleshooting.

### Search

The list filters as you type. Search covers the action, the resource, the user name and the details of an entry.
Two more filters narrow the list by method (DELETE, PATCH, POST or PUT) and by outcome (Failed or Succeeded).

### Log Table

| Column     | Description                                                           |
| ---------- | --------------------------------------------------------------------- |
| Expand     | Click to reveal full JSON details of the event                        |
| Timestamp  | When the action occurred                                              |
| User       | Who performed the action (or "System" for automated events)           |
| Action     | HTTP method (POST/PUT/PATCH/DELETE) with color coding + endpoint path |
| Resource   | Resource type and ID affected                                         |
| IP Address | Client IP address for the request                                     |

### Action Color Coding

| Method | Color             | Meaning                   |
| ------ | ----------------- | ------------------------- |
| POST   | Default           | Resource creation         |
| PUT    | Secondary         | Full resource replacement |
| PATCH  | Secondary         | Partial update            |
| DELETE | Destructive (red) | Resource deletion         |

### Expanded Details

Click the expand chevron on any row to see the full JSON payload, including before/after values for mutations.

Pagination supports configurable page sizes. Results are sorted by most recent first.

---

## Database

**Route:** `/settings/database`
**Required Role:** SYSOP only

Four panels to look into the database: Schema, ERD, Data and SQL. They work only with SQLite, and only when
`databaseAdmin.enabled` is `true` in the config file; the default is `false`. [ADMIN_DB.md](ADMIN_DB.md) describes
them.

---

## Runtime Config

**Route:** `/settings/runtime-config`
**Required Role:** SYSOP only

Read-only view of the configuration the app started with: the config file merged with the defaults. A filter finds
sections and keys. Keys, secrets and credentials are redacted, and of the alert webhook's address only the host is shown. To change a value, edit the config file and restart.

---

## Bug Reports

**Route:** `/settings/bugs`
**Required Role:** ADMIN or higher

Bug reports and feature requests that users sent with the bug report button. Search them, or filter by status (open, in
progress, resolved or closed) and by kind (bug or feature). Change a status right in
the list. Open a report to read it in full or to mark it as superseded by another one. Superseded reports are hidden until you turn on their switch.
