-- One computer at a time per account: the current sign-in session, which computer has it,
-- and since when. Signing in elsewhere replaces it, and the earlier computer signs out.
ALTER TABLE users ADD session_id NVARCHAR(64) NULL, session_computer NVARCHAR(255) NULL, session_started_at DATETIME2(7) NULL;
