# White Star Calibration architecture

White Star Calibration is a standalone Windows desktop app for tracking instruments, systems, and
their calibration records. It is built with [Tauri 2](https://tauri.app): a Rust
backend owns all data access and business rules, and a React + [HeroUI v3](https://heroui.com)
frontend renders the UI inside the Windows WebView2.

```
┌──────────────────────────── whitestarcal.exe ────────────────────────────┐
│                                                                          │
│  React + HeroUI (src/)          Tauri commands (src-tauri/)              │
│  ─────────────────────   invoke ──────────────────────────               │
│  pages, components  ───────────▶ commands.rs  ── thin wrappers           │
│  lib/api.ts (typed)  ◀───────── CommandError  ── errors → UI shape       │
│        ▲                              │                                  │
│        │ generated types              ▼                                  │
│  src/bindings/*.ts ◀── ts-rs ── whitestar-core (crates/whitestar-core)   │
│                                  model, validation, schedule rules,      │
│                                  Store trait                             │
│                                       ▲                                  │
│                                       │ implements                       │
│                                 whitestar-store (crates/whitestar-store) │
│                                  one SQL store for SQLite, PostgreSQL,   │
│                                  MySQL/MariaDB, and SQL Server           │
└──────────────────────────────────────────────────────────────────────────┘
```

## Repository layout

| Path | What it is |
|---|---|
| `crates/whitestar-core` | Domain types, validation, calibration-date rules, and the `Store` trait. No I/O. |
| `crates/whitestar-store` | Database backends. `migrations/<backend>/` holds each backend's SQL migrations. `tests/store_contract.rs` is the behavior every backend must pass. |
| `src-tauri` | The desktop shell: config file, app state, and the Tauri commands the UI calls. |
| `src` | React frontend. `src/bindings` is **generated**; don't edit it by hand. |
| `docs` | Design notes like this one. |

## Decisions

These were agreed on before development started (2026-11-20).

| Area | Decision |
|---|---|
| App shell | Tauri 2 (Rust) + React 19 + HeroUI v3 + Tailwind CSS v4. |
| Databases | Local SQLite file, **or** remote PostgreSQL, Microsoft SQL Server, or MySQL/MariaDB. |
| Users | Multi-user with logins and roles stored in the database. |
| Certificates | Files stored on a configured shared folder/UNC path; the database stores the path. |
| Change history | Full audit trail: who, when, why, old value, new value. Records are archived, never deleted; only list entries nothing uses yet can be deleted (audited). |
| Hierarchy | A System contains Instruments. Each item keeps its own calibration schedule. |
| Pick lists | Location, Department, Owner, Manufacturer, Calibrated By (providers), and Status are admin-managed lists; technicians can add entries (but not edit or delete them). Service records have a **service type** (seeded: Calibration, Repair); a service is done by either a calibration provider or the item's manufacturer. |

## Core rules

All of these live in `whitestar-core` so every backend applies them identically.

* **Asset tag** is required and unique (case-insensitive). **Description** is required.
* **Hierarchy**: only Instruments can have a parent, and the parent must be a non-archived
  System. A System that still contains items can't become an Instrument or be archived.
* **Calibration interval** is a number plus a unit (days or months). Month arithmetic clamps
  to the end of the month (Jan 31 + 1 month = Feb 28/29).
* **Derived dates** (`schedule::derive_dates`):
  * *first calibration* is a recorded fact: kept if entered, otherwise filled with the earliest
    calibration known (the earliest record, or a last date entered before any records existed);
  * *last calibration* is the latest non-archived record's date. While an item has no records
    it is the manually entered value (`last_cal_date_entered`, for items migrated from an older
    system), which is stored separately so it comes back if every record is archived;
  * The **warranty end date** defaults to one year after the date put into service when left empty.
  * Only **service records whose type counts as a calibration** (Calibration by default; not Repair)
    set the last calibration date and a due date. Changing whether a type counts re-derives the
    affected items' dates.
  * *next calibration* is always last + interval and is never edited directly. With **End of month**
    on, it moves to the last day of that month (12 months from Nov 20, 2026 is Nov 30, 2027).
* **Due status**: an item whose status has *tracks due* switched off (Out of Service, Retired,
  Lost, Calibration Not Required) is *not tracked*. Otherwise it is *overdue*, *due soon*
  (within 30 days), *current*, or *no schedule*.
* **Calibration records** can't be dated in the future and can't move to a different item;
  each one stores the due date it established at the time.
* **Concurrency**: every editable row has a `row_version`. Updates must send the version
  they loaded; if someone else saved first, the update is rejected with a conflict instead
  of silently overwriting.
* **No hard deletes**: assets and records are archived; list entries and user accounts are deactivated.

## Settings and Preferences

* **Settings** (administrators only; the sidebar hides it from everyone else and the page refuses
  them) holds the organization's settings in four tabs: **Configuration** (currency, date format,
  attachments folders, email server), **Certificate Template**, **Database** (connection, copying data, backups, updates), and
  **Security** (idle lock, password rules). The open tab is kept in the address (`?tab=`).
* **Preferences** (everyone, from the button under their name at the bottom of the sidebar) holds
  settings for the signed-in user alone. Today that's the theme, kept in the webview's local storage per
  user on each computer (`heroui-theme:user:<id>`); the sign-in screens use the last theme chosen there.

## Users, roles, and the audit trail

* **First run**: when the database has no accounts, the app shows a setup screen that creates the
  first Administrator. There are no default credentials.
* **Roles** (`Role` in `whitestar-core`, mirrored by `src/lib/permissions.ts`):

  | Role | Can |
  |---|---|
  | Administrator | Everything: users, pick lists, settings, the full audit log |
  | Technician | Create, edit, and archive Instruments, Systems, and Calibration Records; add list entries |
  | Viewer | Read records, change nothing. The Lists, Users, Audit Log, and Settings pages are hidden; Preferences is theirs |

  The UI hides what a role can't do, but every Tauri command checks the role itself
  (`require` in `src-tauri/src/commands.rs`), so hiding is never the protection.
* **Passwords** are hashed with Argon2id (random salt per hash). Admins can force a change at next
  sign-in; new accounts default to that. A failed sign-in takes the same time whether or not the
  username exists.
* **Password rules** (`PasswordPolicy`, Settings > Security, stored in `app_settings`): a minimum
  length (8 to 128, default 10), optionally a capital letter, a number, and a special character (not a
  letter, number, or space), never the username, and optionally an expiry in days. Every new password
  is checked (new accounts, resets, changes); existing ones aren't. `users.password_changed_at` is
  stamped whenever a password is set (schema 17 starts existing accounts' clocks at the upgrade). At
  sign-in an expired password is marked `must_change_password` (audited as "Password expired"), so
  the user goes straight to choosing a new one. The rules travel in `auth_status` so the sign-in
  screens can show and check them.
* **Password reset requests**: after a failed sign-in the screen says to ask an administrator; after
  three for the same username it offers "Request password reset", which stamps
  `users.reset_requested_at` (active accounts only; the command succeeds either way, so it can't
  reveal which usernames exist). Administrators get a red count on Users in the sidebar and a badge
  on the user's row until a new password is set. The sidebar checks the count every minute and on
  window focus with `require_passive`, which checks the session like `require` but doesn't count as
  activity, so it never keeps an idle session from locking.
* **Sessions** live in memory in the desktop process. Each command re-reads the account, so a user an
  admin deactivates or demotes is affected on their next action, even on another computer sharing the
  database.
* **One computer per account**: signing in stores a random session id, the computer's name, and the
  time in `users.session_id`, `session_computer`, and `session_started_at` (schema 24), replacing
  whatever was there. Each command, and `auth_status` (which the UI asks every 15 seconds while
  someone is signed in, even when idle or locked), compares this computer's id with the account's.
  When they differ, the account signed in elsewhere: this computer signs out, audits "Signed out"
  with the reason "Signed in on <computer>", and the sign-in screen says who signed in where and
  when. Signing out clears the id only if it's still this computer's, and closing the app signs out
  (audited as "Closed White Star Calibration"; it gives up after 3 seconds if the database doesn't
  answer). Copies between databases don't carry sessions.
* **Who's signed in** (Users page, administrators only): an open app checks in about once a minute
  (`users.session_seen_at`, schema 25; `auth_status` does it, so idle and locked screens count). The
  Signed in column shows each account's computer and since when, or "Not responding" when it hasn't
  checked in for 3 minutes (it crashed, lost power, or is asleep or offline). **Sign out** ends the
  session and records who did it (`session_ended_by`, `session_ended_at`, and an audit entry with the
  reason "Signed out by an administrator"); that computer finds no session at its next check, goes
  back to the sign-in screen, and says which administrator signed it out. Administrators sign
  themselves out with Sign out, not from this page.
* **Auto-lock**: after the admin-configured idle time (default 15 minutes), the app locks and asks for
  the password. The backend enforces the same timeout, and the UI stays mounted underneath, so unsaved
  form input survives the lock.
* **Reasons**: editing, archiving, or restoring an existing Instrument, System, service record, or
  file asks for a reason. It's recommended, not required, and stored with the audit entry when given.
* **Audit trail**: every write inserts an `audit_log` row in the same transaction: user, computer, time,
  action, subject, reason, and a field-by-field list of old and new values built by `whitestar_core::audit`.
  The computer is the name of the one the app runs on (`COMPUTERNAME` on Windows, the host name on Linux),
  or, if it has none, the IP address it reaches the database server from; the log shows it as
  `username@computer`. Entries from before schema version 23 have none.
  Sign-ins (including failures), sign-outs, password changes, resets and reset requests, and settings changes are
  logged too. In SQLite, triggers reject any `UPDATE` or `DELETE` on the table. Each item's page shows
  its own history; admins see the full log.

## Attachments

* An administrator sets the **attachments folders** in Settings > Configuration, ideally network shares such as
  `\\server\share\WhiteStarCal` that every user reaches by the same path: one for calibration
  certificates (`attachments_root`, required before anything can be attached) and optional ones for
  photos, service manuals, and other documents (documents and files of type Other). A type without
  its own folder is saved in the certificates folder. Saving checks that this computer can write to
  each folder that changed.
* Each file records the folder it was saved in (`attachments.storage_folder`, schema 18; files from
  before then are in the certificates folder), so changing a folder later only affects new files.
* **Service manuals** attached to one item are listed on every item with the same manufacturer and
  model number (model compared ignoring case), marked "Shared from" the item they're attached to,
  where they're archived or restored.
* Attaching **copies** the chosen file into its type's folder:
  * `<ASSET-TAG>/<file>` for files on an Instrument or System;
  * `<ASSET-TAG>/<YYYY-MM-DD>/<file>` for files on a calibration record (the calibration date).

  Names are made safe for Windows, and a name that's already taken gets " (2)", " (3)", and so on.
  The database stores the path *relative to the folder*, so the share can move as long as the
  structure under it is kept. Paths are unique within each folder.
* Each file's **SHA-256 fingerprint** and size are recorded. Opening a file re-checks the
  fingerprint: a changed file triggers a warning before it opens, and a missing file is reported with
  where it was expected. The same file can't be attached twice to the same item or record.
* Files are opened in their default Windows program and can be shown in File Explorer. Removing a file
  from the list **archives** it (a reason is recommended); the file itself is never deleted.
* Technicians and Administrators can attach and archive files; everyone can open them. Every attach
  and archive is written to the audit trail.

## Database portability

One `Store` implementation (`whitestar-store/src/store.rs`) serves every backend. Its queries are
written once in a small portable dialect (`whitestar-store/src/sql`): numbered placeholders (`?1`,
which may repeat), `TRUE`/`FALSE`, `LOWER()` for case-insensitive comparison, and helpers instead of
`RETURNING`, `LIMIT`, and upserts. Just before running, each query is rewritten for the server
(`$1` for PostgreSQL, `?` with the parameters reordered for MySQL, `@P1` and `1`/`0` for SQL Server).

| Backend | Driver | Schema | Windows login |
|---|---|---|---|
| SQLite | sqlx | `migrations/sqlite` (versions 1 to 27) | n/a (a file) |
| PostgreSQL 12+ | sqlx | `migrations/postgres` (5 onward) | No. Use a database account; a blank password falls back to the user's `pgpass.conf`. |
| MySQL 8 / MariaDB 10.5+ | sqlx | `migrations/mysql` (5 onward) | No. Use a database account. |
| SQL Server 2016+ / Azure SQL | tiberius | `migrations/mssql` (5 onward), run by White Star Calibration's own migrator | **Yes** (SSPI: each person's own Windows account, no stored password) |

The server schemas match SQLite's version 5, so a schema version means the same thing everywhere
and future migrations share numbers. All store timestamps in UTC to the microsecond, the finest
every backend keeps, so copies between backends are exact. The audit table is append-only on every
backend (triggers reject updates and deletes). Every backend must pass `tests/store_contract.rs`;
CI runs it against SQLite on Windows and against PostgreSQL 17, MySQL 8.4, MariaDB 11.4, and SQL
Server 2022 in service containers on Linux.

White Star Calibration was called PolarisCal until version 0.7.0. A few names inside
databases keep the old name, because existing databases already have them: the migration
files (sqlx refuses to open a database whose applied migrations have changed, comments
included), SQL Server's `polaris_schema_migrations` table, and its `polariscal_schema` upgrade
lock. Nobody sees them in the app.

SQLite runs in WAL mode for local files and falls back to rollback journaling when the file is
on a network share (UNC path), where WAL is unsafe. A shared SQLite file works for a few users but
a database server is better for more.

### Preparing a server

Create an empty database (for example `whitestarcal`) and an account with these permissions in it;
White Star Calibration creates its tables on first connect, and the account then owns them:

| Server | Permissions |
|---|---|
| MySQL / MariaDB | `SELECT, INSERT, UPDATE, DELETE, CREATE, ALTER, INDEX, REFERENCES, TRIGGER` on the database (`GRANT ... ON whitestarcal.* TO ...`). Server-wide privileges aren't needed. With binary logging on, creating the audit triggers also needs `SUPER` or the server setting `log_bin_trust_function_creators = 1`. |
| PostgreSQL | `USAGE` and `CREATE` on the schema (usually `public`; PostgreSQL 15 and later no longer grant `CREATE` there to everyone), or ownership of the database. |
| SQL Server | `CREATE TABLE` on the database and `ALTER, SELECT, INSERT, UPDATE, DELETE, REFERENCES` on the schema (usually `dbo`), or membership in `db_owner`. |

Before setting up a new database (Save and connect, Copy data, or startup), the app checks that the
account has these and, if not, names what's missing and shows the statement that grants it, so
nothing is half made. The connection test reports the same. The check (`whitestar-store/src/access.rs`)
asks PostgreSQL and SQL Server directly (`has_schema_privilege`, `HAS_PERMS_BY_NAME`); MySQL and
MariaDB have no such function, so it runs each statement against a table that doesn't exist: the
server checks the permission first, so the error says either "command denied" or "doesn't exist".
SQL Server's database collation should be case-insensitive (the default). The connection can be
encrypted; "Always, with a trusted certificate" requires a certificate this computer trusts.

## Configuration

On first run the app writes `%APPDATA%\com.whitestarcal.desktop\config.json`, pointing at a
SQLite database in the same folder:

```json
{
  "database": {
    "backend": "sqlite",
    "path": "C:\\Users\\<you>\\AppData\\Roaming\\com.whitestarcal.desktop\\whitestarcal.db"
  }
}
```

Administrators change it from **Settings > Database > Database connection**, or before signing in from the
connection button in the top-left corner of the sign-in screens. There, if the current database
works and has accounts, an administrator of it enters their username and password first
(`unlock_connection_settings`, which unlocks the settings for 10 minutes without starting a session;
failures are audited as failed sign-ins). Anyone may change it when White Star Calibration can't connect, or when
the database has no accounts yet, since they could edit the file anyway. Saving connects first
(setting White Star Calibration up in a new database) and only then writes the file; the user is signed out and
signs in to the new database.

The **connection light** (`connection_status`, available without signing in; shown on the sign-in
screens and in the sidebar) is green when connected and set up (sign-in available), yellow when
connected or the file was found but White Star Calibration isn't set up there (no accounts), and red when the
server refuses the connection or the file is missing. A missing SQLite file is only created on a
brand-new install; afterwards it's reported, so a moved or deleted database never silently becomes a
new empty one. **Try again** reopens the configured database (`retry_connection`).

### Shared settings file

So IT configures the connection once, every computer can follow a **shared settings file** on a
network share instead:

```json
{ "shared_settings_file": "\\\\server\\share\\WhiteStarCal\\whitestarcal-connection.json", "database": { ... } }
```

The shared file holds `{ "database": { ... } }` in the same format. An administrator can create or
change it from the connection dialog. A relative SQLite path in it is relative to the file. A
password saved in it is readable by anyone who can read the share, so restrict the share, or use SQL
Server with Windows login so no password is stored at all. A new computer's first-run screen offers
**Connect to an existing database** to follow the shared file instead of starting a new database.

If the database can't be opened, the app still starts and shows the problem with options to retry
(which really reconnects) or change the connection.

## Copying data between databases

**Settings > Database > Copy data to another database** (administrators) copies every table, ids included, into
a new, empty database of any type: users with their password hashes, items, calibration records,
file records, lists, settings, and the whole audit trail. It runs in one transaction on the target,
refuses a target that already holds data, verifies each table's row count, and records the copy in
both audit trails (`Data copied out` / `Data copied in`). The copy doesn't switch computers over;
the dialog offers to switch this one, and a shared settings file switches everyone. Attached files
stay where they are, since the database stores paths relative to the attachments folder.

### Backups

**Settings > Database > Back up database** (administrators) is the same copy into a new SQLite file
the administrator picks in a save dialog, from any type of database. It's written beside the chosen
file as `<name>.partial` and moved into place only after the row counts check out, so a failed backup
leaves an existing file as it was; on Windows a file that is open isn't replaced. Backing up over the database in use
is refused. The source records the time in `app_settings` (`last_backup_at`, which saving settings
leaves alone) and audits `Backed up all data (N rows) to ...`.

The **backup reminder** (`backup_reminder`, on by default; `backup_reminder_days`, 90 by default,
1 to 3650) shows administrators a dialog after they sign in once that many days have passed since the
last backup, or, when there hasn't been one, since the first account was set up. Its button opens the
Database tab.

## Email

Schema 27. White Star Calibration sends email through an SMTP server an administrator enters in
**Settings > Configuration** (server, port, STARTTLS / SSL/TLS / none, username, password, from
address and name; `mail_*` keys in `app_settings`, kept apart from `AppSettings`, which every user
reads). The password is stored in the database, so it should belong to an account made for this;
it's never sent to the screen. **Send test** tries the settings as entered. Sending uses `lettre`
with the same TLS library as the database drivers. Microsoft 365 and Gmail sign-in (OAuth) aren't
supported yet; a relay or an app password works.

What's sent is a **mailing** (`mailings`): one per report, plus two alerts, each with recipients
(users, owners, and other addresses; anyone without an address is skipped) and a schedule
(never, daily, weekly on a day, monthly on a day 1 to 28):

* **Reports** (Technicians and Administrators): **Email...** on the Reports page sends the report on
  screen as an Excel file and saves its filters, recipients, and schedule. Its preview shows the
  email as sent: the message text is written on the screen (`reportContent`), and the backend
  only adds the footer.
* **Due reminders to owners** (Email page, administrators): each owner gets their own items due
  within N days or overdue, listed in the message and attached.
* **Out-of-tolerance notices** (Email page): when a service record is saved newly received out of
  tolerance or inoperative, the backend emails the item's owner, its department's point of
  contact, and the alert's recipients.

There's no server to send scheduled mail, so every signed-in copy of the app checks every five
minutes (`claim_due_mailings`): a mailing is due once its latest send time (6 AM local on its day)
has passed since it was last sent or scheduled (`whitestar_core::mail::is_due`). A copy takes a due
mailing by setting `claimed_until` (15 minutes) only if nobody else holds it, builds the report the
way the Reports page does (`src/lib/mail.ts`), and hands it to `send_scheduled_mailing`, which
looks up the recipients from the saved mailing (never from the screen). A failed send is retried
when the hold runs out. If no copy is open on the day, it goes out when one next is. Every email
sent or tried is logged (`mail_log`) and listed on the Email page.

## Service records and currency

Calibration records are called **service records** in the app (the table is still
`calibration_records`). Each has a service type from an admin-managed list; the type's
"Counts as a calibration" switch decides whether the record moves the item's schedule. Costs are
shown with the organization's **currency symbol** (Settings; $ by default), in the app, reports, and
Excel exports. The symbol is display only; amounts are never converted.

### Billing

The **Billing** page (Technicians and Administrators) lists the service records of every outside
vendor (a calibration provider not marked Internal), a section per vendor, with what is and isn't
invoiced. **Enter invoice** takes the invoice number and date, the vendor's records it bills (only
those not on another invoice), each one's line number, and the invoiced prices, shown against the
recorded costs. Saving (`save_invoice`, schema 22: `invoice_number`, `invoice_line`, and
`invoice_date` on `calibration_records`) logs the invoice on those records and sets their cost to
the invoiced price, audited with the reason "Invoice <number>". An invoice is identified by vendor
and number: typing the number of one that's already entered (or clicking it in the list) opens it,
and saving it again with fewer records takes the others off it. A record whose performer is changed
to someone else comes off its invoice.

### Calibration extensions

The built-in **Calibration Extension** service type (it can be renamed or made inactive, but not
deleted, and never counts as a calibration) authorizes an item for use past its due date. An
extension record has no performer, certificate, or cost; it records who authorized it (the
Technician, filled with the user's name) and a length in days. The item's next calibration becomes
the extension's date plus those days, and the last calibration stays as it was. An extension never
shortens the schedule, and the next calibration on or after its date ends it. While it lasts the
item's status is **Calibration extended**; it is still counted and listed with the overdue items.

### Aggregate Systems

A System either has its own cycle or takes its schedule from its Instruments
(`assets.cal_aggregate`). An aggregate System has no interval or calibration dates of its own;
its next calibration is the soonest `next_cal_date` among its tracked, unarchived Instruments,
worked out in the item query when read, so it follows every calibration, status change and
move without being stored. The Dashboard leaves aggregate Systems out, since their Instruments
are already counted. Instruments chosen when creating a System are moved into it in one
transaction (`Store::add_to_system`), each audited as an edit.

An Instrument in a System is wherever the System is: saving it, or moving it into a System,
gives it the System's location and department, and changing a System's location or department
passes the change to its Instruments in the same transaction (each audited as an edit).

### Failed calibrations and built-in statuses

Four statuses are built in (a `builtin_role` column marks them, so they can be renamed but not
deleted): **Out for Calibration** and **Out for Repair** always track due dates, so an item away
for service still shows when it's overdue or due soon (the Dashboard gives it a second badge with
its status). **Retired** and **Storage** never do. Storage is for items out of active use but
not retired: their next calibration date is left as it was, so an item put back into service is
due on its original schedule, overdue straight away if that date passed while it was stored. A calibration returned as **Fail** doesn't move the item's
last or next calibration date, since the item isn't fit for use. Saving one asks whether the item
is being sent for repair or retired, and the record and the status change are saved together (the
status change is audited as an edit of the item).

Service types marked **Repair** (a switch on the list; the upgrade sets it on types already named
like a repair) close the loop: a repair returned as Fail retires the item, and one returned as Pass
or Limited asks what status the item gets back, suggesting the status it had before the failure.
An item remembers that status (`previous_status_id`) whenever a service record changes its status.
A failed repair that also counts as a calibration retires the item without the repair-or-retire
question.

## Check-out (Available Inventory)

An Instrument's **Owner** is who it's checked out to. The **Available Inventory** page lists
Instruments with no owner that aren't retired or away for calibration or repair, and, under
**Checked out**, the rest by owner. Technicians and Administrators select instruments and
**check out** (set the owner), **check in** (clear it), or **transfer** (owner to owner) through
`Store::change_owner`: one transaction for all the chosen items, refused as a whole if any is
archived, a System, or in the wrong state (checking out one that's already out, and so on). Each
item gets an audit entry (`Checked out` / `Checked in` / `Transferred`) with the Owner change and
the optional note as its reason. `assets.owner_since` (schema 19) records when the current owner got
it, also when the owner is changed on the edit form; it's empty for assignments made before then.
The check-out dialog warns about instruments that are overdue or in Storage.

**Requests.** Viewers can't change owners themselves; they select instruments and **request a check
out or transfer** to an owner, with an optional note (`owner_requests`, schema 20). Check-in can't
be requested, since it means handling the item back into the store. One request may wait per item,
and a request is refused if the change couldn't be made now. Waiting requests are listed under
**Requests** for everyone, with a red count on Available Inventory for Technicians and
Administrators (checked in the background, not counted as activity). They **approve** it, which
makes the change exactly as a direct check-out or transfer would (and fails the same way if the
item has moved on, leaving the request waiting), recorded with "Requested by ..." as its reason;
or **decline** it, with an optional note. The person who asked can **cancel** a waiting request.
Requesting, declining, and cancelling are audited on the item too. Requests decided in the last 30
days stay listed with their outcome.

**Users and owners.** An administrator links a user account to an Owner entry (Users page,
`owners.user_id`, schema 21; one each way). Owner dropdowns show a user icon on linked owners. A
transfer request for an item held by a linked owner is addressed to that user
(`owner_requests.approver_user_id`), who approves or declines it (Technicians and Administrators
still can); requests for unlinked owners, and check-out requests, go to Technicians and
Administrators. **Request instrument** on an item's page asks its holder to hand it over to the
requester's own Owner entry, so it needs the requester to be linked. A linked owner can't be edited
or deleted on the Lists page (it's managed with the account), and it's active exactly when its
user is: deactivating or reactivating the user, or linking, sets it.

**Contact details** (schema 26). The pick lists carry contact details, shown in a card when the
pointer rests on (or keyboard focus reaches) an item's Manufacturer, Location, Department, or Owner,
or a service record's provider in the item's service history:

* Calibration providers: a point of contact (name and email), and an outside provider's address.
* Manufacturers: the service department's phone, email, and address.
* Owners: email and department. A linked owner has its user's: users have an optional department
  (Users page) beside their email.
* Departments: a point of contact chosen from the Owners list; the card shows that owner's
  current email, so it follows changes to it.
* Locations: the department they belong to, with that department's contact on the card.

Addresses are one free-form box, since street/city/state/ZIP doesn't fit every country. A
department that owners, locations, or users belong to, or an owner who is a department's contact,
can't be deleted (make it inactive instead). Departments and owners point at each other, so a copy
between databases fills in those links (and `assets.parent_id`, `users.department_id`, and
`locations.department_id`) after every row is in.

## Reservations

Anyone can reserve an Instrument for a span of days (`reservations`, schema 21). Reserving only
books the days; the instrument is handed over (checked out) when it starts and checked in when it's
returned. The reserve dialog checks the dates as they're picked (`check_reservation`):

* free: **Reserve** books it straight away;
* checked out to someone: it can't be reserved until it's returned, so the dialog offers
  **Request instrument** instead;
* clashing with other reservations: it offers the **next free dates** of the same length, and when
  the only clash is a reservation that started earlier, **asking its holder to end theirs early**.
  That books the new reservation as *pending*; the holder accepts (theirs then ends the day before)
  or declines. Cancelling the earlier reservation lets a pending one go ahead.

While an instrument has a booked reservation that hasn't ended, it can only be checked out or
transferred (or requested) to the person it's reserved for, through their linked Owner entry:
everything else is refused until that reservation ends or is cancelled. Available Inventory shows
such instruments with a **Pending reservation** badge. Check-in is never held up. The person a
reservation is for (or a Technician or Administrator) can **edit** its dates and note while it's
booked; once it has started only its end can move, and the change is checked like a new
reservation (not counting itself, nor the instrument being checked out to them).

The **Reservations** page lists instruments free to reserve now (not checked out, retired, away for
service, or reserved today) with each one's next booking, the user's own reservations, and a month
calendar of everyone's (past ones included). Reservations can be cancelled by the person they're
for or by a Technician or Administrator. Reserving, early-return requests and answers, and
cancelling are audited on the item.

The **Dashboard** has a **Waiting for you** section below Needs attention: requests addressed to the
user, requests to end their reservations early, and for Technicians and Administrators, check-out
requests for no one in particular, reservations that have started but haven't been handed over
(with a one-click check-out to the person's Owner entry), and ones that have ended with the
instrument still out (one-click check-in). The sidebar badges on Available Inventory and
Reservations count the same things.

## Reports and labels

**Reports** (everyone can view them) are built in the UI from the same data the screens use
(`src/lib/reports.ts`), so a report on screen, on paper, and in Excel always match:

* **Due and overdue**: items overdue or due within a window (overdue only, 30/60/90 days, a year),
  filterable by location, department, and owner, soonest first with days left. Items whose status
  doesn't track due dates are left out.
* **Out of tolerance**: calibrations in a date range where the item arrived out of tolerance or
  inoperative, with how it was returned, for impact assessments.
* **Instrument register**: every item with its identity, assignment, status, and schedule.
* **Invoiced calibrations**: service records on outside vendors' invoices, by vendor, invoice, and
  line, for one vendor or all and one year (of the invoice date) or all, with a total.
* **Calibration history**: one item's calibrations (from its page, "Print or export").

**Export to Excel** writes a real `.xlsx` (via `rust_xlsxwriter`): dates as Excel dates, money as
numbers, a frozen header row with filters, and a line saying what was filtered and when.
**Print or save PDF** uses the Windows print dialog; print styles hide the app and switch wide
reports to landscape.

**Calibration labels** print each item's tag, last calibration date, who calibrated it (from the
latest calibration record), and due date, on Letter 30-up (Avery 5160 size), Letter 10-up (5163),
A4 14-up (L7163), or one label per page for label printers. A part-used sheet can be reused by
skipping its used positions.

## Calibration certificates

Generate Certificate issues a certificate for an internal item or an external customer's
equipment. The details are entered on the left and the certificate is drawn on the right by
`CertificateView`, an HTML page laid out at its real paper size. Saving the PDF prints that
same element through WebView2's `PrintToPdf` (`src-tauri/src/certificates.rs`), with
everything else on the page hidden for print, so the file always matches the preview and
its text stays selectable.

Settings > Certificate Template holds the organization's layout (name, address, logo as a
data URL, accent color, border, font, paper, temperature unit, statement, footer) and the
numbering pattern, as JSON in `app_settings` (`certificate_template`). The counter lives in
its own keys (`certificate_next_number`, `certificate_number_year`) and is read and advanced
in the same transaction that inserts the certificate; the unique index on
`certificates.certificate_number` stops two computers issuing the same number.

Each issued certificate is kept in `certificates` with its details and a copy of the
template as JSON, so a reprint from Issued Certificates looks the same after the template
changes. For internal certificates the PDF is also attached to the item when an attachments
folder is set.

Calibrated by and Approved by are free text, or a White Star Calibration user picked from a list. A
user's signature (an image saved on the Users page, in `users.signature`) is printed above
their line; the store copies it from the user into the certificate when issuing, never from
what the page sends. A blank Approved by means the person who calibrated it approved it.

For an internal item picked from the list, Generate Certificate can also add a service
record to it (service type and provider chosen on the page, the certificate number filled
in) and attach the PDF to that record. The record is created right after the certificate
is issued, with the regular service record command; if it fails, the certificate stands
and the page says so. It never changes the item's status.

Test data is an optional PDF appended to the certificate PDF after it is printed
(`src-tauri/src/pdf_merge.rs`, using lopdf). Only its file name is kept with the
certificate; to include it in a later copy, attach the file again.

## Installers and updates

White Star Calibration runs on **Windows** (WebView2) and **Linux** (WebKitGTK) from the same code; CI builds,
lints, and tests on both. `npm run tauri build` produces, on Windows, a per-machine `.msi` for IT
deployment and a per-user NSIS `.exe`; on Linux, an AppImage, a `.deb`, and an `.rpm`. Pushing a
`v*` tag runs the **Release** workflow: it creates one draft release, builds both systems'
installers (signed with the updater key) into it, then writes `latest.json` with an entry per
installer type (`windows-x86_64-msi`, `windows-x86_64-nsis`, `linux-x86_64-appimage`, and `deb`/`rpm`
when they're signed), so every install updates from the same release with the kind of file it was
installed from. On Linux, the AppImage is the one to use on distributions without dpkg or rpm (Arch,
CachyOS); `.deb` and `.rpm` updates ask for an administrator password.

What differs by system: certificate PDFs are printed by WebView2's PDF printer on Windows and by
WebKitGTK through GTK's "Print to File" printer on Linux; Windows sign-in to SQL Server exists only
on Windows (Linux offers a SQL Server account); example paths use `\\server\share` or `/mnt/...`;
and on Linux, WebKitGTK's DMA-BUF renderer is turned off at startup (it shows a blank window on some
graphics drivers) unless `WEBKIT_DISABLE_DMABUF_RENDERER` is already set.

The app checks that `latest.json` on GitHub once per launch (unless an administrator turns checks
off in Settings, for example where IT deploys updates) and in Settings on request. A new version is
shown in the sidebar and installed from Settings; Tauri verifies its signature against the public
key in `tauri.conf.json` before installing, then restarts the app. While the repository is private,
checks report that the update server can't be reached. Installers aren't code-signed yet.

## Roadmap

1. **Foundation** ✅: Tauri/React/HeroUI shell, core model and rules, `Store` trait, SQLite backend and migrations, read-only screens, CI.
2. **Core data entry** ✅: forms for Instruments/Systems and Calibration Records, list management, detail views with child items and calibration history.
3. **Users and audit trail** ✅: logins, roles (Admin / Technician / Viewer), reasons for change, field-level change history, idle auto-lock.
4. **Certificates** ✅: attach files from the configured share to items and calibration records, with fingerprint checks.
5. **Remote databases** ✅: PostgreSQL, MySQL/MariaDB, and SQL Server (with Windows login), a connection settings screen, shared settings files, and copying data between databases.
6. **Reports and release** ✅: due/overdue, out-of-tolerance, register, and item-history reports with Excel export and printing; calibration labels; installers, a release workflow, and signed auto-updates.
