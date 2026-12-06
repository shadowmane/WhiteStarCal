-- One computer at a time per account: the current sign-in session, which computer has it,
-- and since when. Signing in elsewhere replaces it, and the earlier computer signs out.
ALTER TABLE users ADD COLUMN session_id VARCHAR(64) NULL;
ALTER TABLE users ADD COLUMN session_computer VARCHAR(255) NULL;
ALTER TABLE users ADD COLUMN session_started_at DATETIME(6) NULL;
