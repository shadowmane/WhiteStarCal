-- Email. The mail server is kept in app_settings (mail_* keys).
-- * mailings: a saved report or alert, what it sends (kind, report, options), to whom
--   (recipients, JSON: user ids, owner ids, addresses), and how often (frequency, day).
--   `slot` names it ('report:due', 'owner_reminders', ...): one of each. A copy of the app
--   that sends a due mailing holds it until claimed_until, so only one copy sends it.
-- * mail_log: every email sent or tried, for administrators.
CREATE TABLE mailings (
    id BIGINT IDENTITY(1,1) NOT NULL PRIMARY KEY,
    slot NVARCHAR(40) NOT NULL,
    kind NVARCHAR(20) NOT NULL,
    report NVARCHAR(20) NULL,
    options NVARCHAR(MAX) NOT NULL,
    recipients NVARCHAR(MAX) NOT NULL,
    frequency NVARCHAR(10) NOT NULL,
    day INT NULL,
    is_active BIT NOT NULL CONSTRAINT df_mailings_is_active DEFAULT 1,
    scheduled_at DATETIME2(7) NOT NULL,
    last_sent_at DATETIME2(7) NULL,
    claimed_until DATETIME2(7) NULL,
    created_at DATETIME2(7) NOT NULL,
    updated_at DATETIME2(7) NOT NULL,
    CONSTRAINT ux_mailings_slot UNIQUE (slot),
    CONSTRAINT ck_mailings_kind CHECK (kind IN ('report', 'owner_reminders', 'oot_notice')),
    CONSTRAINT ck_mailings_frequency CHECK (frequency IN ('never', 'daily', 'weekly', 'monthly'))
);
CREATE TABLE mail_log (
    id BIGINT IDENTITY(1,1) NOT NULL PRIMARY KEY,
    sent_at DATETIME2(7) NOT NULL,
    mailing_id BIGINT NULL,
    subject NVARCHAR(MAX) NOT NULL,
    recipients NVARCHAR(MAX) NOT NULL,
    status NVARCHAR(10) NOT NULL,
    error NVARCHAR(MAX) NULL,
    sent_by NVARCHAR(200) NOT NULL,
    CONSTRAINT fk_mail_log_mailing_id FOREIGN KEY (mailing_id) REFERENCES mailings (id),
    CONSTRAINT ck_mail_log_status CHECK (status IN ('sent', 'failed'))
);
CREATE INDEX ix_mail_log_sent_at ON mail_log (sent_at);
