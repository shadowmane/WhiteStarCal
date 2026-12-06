-- Which computer each audit entry came from: its name, or its IP address when it has no
-- name. Empty for entries written before this was recorded.
ALTER TABLE audit_log ADD computer NVARCHAR(255) NULL;
