-- Who is signed in now: when each session last checked in (every minute or so while the app
-- is open), and, when an administrator signed the account out, who did it and when.
ALTER TABLE users ADD session_seen_at DATETIME2(7) NULL, session_ended_by NVARCHAR(100) NULL, session_ended_at DATETIME2(7) NULL;
