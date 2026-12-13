-- Email. The mail server is kept in app_settings (mail_* keys).
-- * mailings: a saved report or alert, what it sends (kind, report, options), to whom
--   (recipients, JSON: user ids, owner ids, addresses), and how often (frequency, day).
--   `slot` names it ('report:due', 'owner_reminders', ...): one of each. A copy of the app
--   that sends a due mailing holds it until claimed_until, so only one copy sends it.
-- * mail_log: every email sent or tried, for administrators.
CREATE TABLE mailings (
    id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
    slot VARCHAR(40) NOT NULL,
    kind VARCHAR(20) NOT NULL,
    report VARCHAR(20) NULL,
    options MEDIUMTEXT NOT NULL,
    recipients MEDIUMTEXT NOT NULL,
    frequency VARCHAR(10) NOT NULL,
    day INT NULL,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    scheduled_at DATETIME(6) NOT NULL,
    last_sent_at DATETIME(6) NULL,
    claimed_until DATETIME(6) NULL,
    created_at DATETIME(6) NOT NULL,
    updated_at DATETIME(6) NOT NULL,
    CONSTRAINT ux_mailings_slot UNIQUE (slot),
    CONSTRAINT ck_mailings_kind CHECK (kind IN ('report', 'owner_reminders', 'oot_notice')),
    CONSTRAINT ck_mailings_frequency CHECK (frequency IN ('never', 'daily', 'weekly', 'monthly'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE mail_log (
    id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
    sent_at DATETIME(6) NOT NULL,
    mailing_id BIGINT NULL,
    subject MEDIUMTEXT NOT NULL,
    recipients MEDIUMTEXT NOT NULL,
    status VARCHAR(10) NOT NULL,
    error MEDIUMTEXT NULL,
    sent_by VARCHAR(200) NOT NULL,
    CONSTRAINT fk_mail_log_mailing_id FOREIGN KEY (mailing_id) REFERENCES mailings (id),
    CONSTRAINT ck_mail_log_status CHECK (status IN ('sent', 'failed'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE INDEX ix_mail_log_sent_at ON mail_log (sent_at);
