-- Email. The mail server is kept in app_settings (mail_* keys).
-- * mailings: a saved report or alert, what it sends (kind, report, options), to whom
--   (recipients, JSON: user ids, owner ids, addresses), and how often (frequency, day).
--   `slot` names it ('report:due', 'owner_reminders', ...): one of each. A copy of the app
--   that sends a due mailing holds it until claimed_until, so only one copy sends it.
-- * mail_log: every email sent or tried, for administrators.
CREATE TABLE mailings (
    id            INTEGER PRIMARY KEY,
    slot          TEXT    NOT NULL UNIQUE,
    kind          TEXT    NOT NULL CHECK (kind IN ('report', 'owner_reminders', 'oot_notice')),
    report        TEXT,
    options       TEXT    NOT NULL,
    recipients    TEXT    NOT NULL,
    frequency     TEXT    NOT NULL CHECK (frequency IN ('never', 'daily', 'weekly', 'monthly')),
    day           INTEGER,
    is_active     INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
    scheduled_at  TEXT    NOT NULL,
    last_sent_at  TEXT,
    claimed_until TEXT,
    created_at    TEXT    NOT NULL,
    updated_at    TEXT    NOT NULL
);
CREATE TABLE mail_log (
    id         INTEGER PRIMARY KEY,
    sent_at    TEXT    NOT NULL,
    mailing_id INTEGER REFERENCES mailings (id),
    subject    TEXT    NOT NULL,
    recipients TEXT    NOT NULL,
    status     TEXT    NOT NULL CHECK (status IN ('sent', 'failed')),
    error      TEXT,
    sent_by    TEXT    NOT NULL
);
CREATE INDEX ix_mail_log_sent_at ON mail_log (sent_at);
