-- One computer at a time per account: the current sign-in session, which computer has it,
-- and since when. Signing in elsewhere replaces it, and the earlier computer signs out.
ALTER TABLE users ADD COLUMN session_id TEXT;
ALTER TABLE users ADD COLUMN session_computer TEXT;
ALTER TABLE users ADD COLUMN session_started_at TEXT;
