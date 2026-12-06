-- Who is signed in now: when each session last checked in (every minute or so while the app
-- is open), and, when an administrator signed the account out, who did it and when.
ALTER TABLE users ADD COLUMN session_seen_at TIMESTAMPTZ NULL;
ALTER TABLE users ADD COLUMN session_ended_by VARCHAR(100) NULL;
ALTER TABLE users ADD COLUMN session_ended_at TIMESTAMPTZ NULL;
