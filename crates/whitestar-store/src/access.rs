//! Whether the signed-in account can set White Star Calibration up in an empty server
//! database: create its tables, indexes, and triggers, then read and write them.
//!
//! Asked before setting up, so a missing permission is reported up front, with the
//! statement that grants it, instead of failing partway through. MySQL and MariaDB
//! can't roll back a half-made schema.

use serde::Serialize;
use sqlx::Row as _;
use sqlx::mysql::{MySqlDatabaseError, MySqlPool};
use sqlx::postgres::PgPool;
use ts_rs::TS;

use crate::sql::{DbError, Pool, mssql};

/// Why the account can't set White Star Calibration up in the database, and how an
/// administrator can fix it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[ts(export)]
pub struct PermissionProblem {
    /// The missing permissions, such as `CREATE` or `TRIGGER`.
    pub missing: Vec<String>,
    /// What's missing, in a sentence or two.
    pub message: String,
    /// SQL a database administrator can run to grant it.
    pub fix: Option<String>,
}

impl PermissionProblem {
    /// The whole problem as one paragraph, for an error message.
    pub fn sentence(&self) -> String {
        match &self.fix {
            Some(fix) => format!(
                "{} A database administrator can fix it with: {}",
                self.message,
                fix.replace('\n', " ")
            ),
            None => self.message.clone(),
        }
    }
}

/// What the account is missing to set up the database `pool` points at, if anything.
/// SQLite files need no permissions beyond the file's own.
pub(crate) async fn setup_problem(pool: &Pool) -> Result<Option<PermissionProblem>, DbError> {
    match pool {
        Pool::Sqlite(_) => Ok(None),
        Pool::Postgres(p) => postgres(p).await,
        Pool::MySql(p) => mysql(p).await,
        Pool::Mssql(p) => sql_server(p).await,
    }
}

fn list(names: &[String]) -> String {
    match names {
        [] => String::new(),
        [one] => one.clone(),
        [rest @ .., last] => format!("{} and {last}", rest.join(", ")),
    }
}

// ---------------------------------------------------------------------------
// MySQL and MariaDB
// ---------------------------------------------------------------------------

/// Everything White Star Calibration does in its database, in the order checked.
const MYSQL_PRIVILEGES: [&str; 9] = [
    "SELECT",
    "INSERT",
    "UPDATE",
    "DELETE",
    "CREATE",
    "ALTER",
    "INDEX",
    "REFERENCES",
    "TRIGGER",
];

/// A table name the probes refer to. It never exists, and no probe can create it.
const PROBE: &str = "_whitestar_access_probe";

/// The server checks permissions before it looks for the table, so each statement
/// fails either with "command denied" (the permission is missing) or with "table
/// doesn't exist" / "duplicate column" (the permission is there). Nothing is created.
fn mysql_probes() -> [(&'static str, String); 9] {
    [
        ("SELECT", format!("SELECT x FROM {PROBE}")),
        ("INSERT", format!("INSERT INTO {PROBE} (x) VALUES (1)")),
        ("UPDATE", format!("UPDATE {PROBE} SET x = 1")),
        ("DELETE", format!("DELETE FROM {PROBE}")),
        // The duplicate column guarantees CREATE TABLE fails after its permission check.
        ("CREATE", format!("CREATE TABLE {PROBE} (x INT, x INT)")),
        ("ALTER", format!("ALTER TABLE {PROBE} ADD COLUMN y INT")),
        ("INDEX", format!("CREATE INDEX ix_probe ON {PROBE} (x)")),
        (
            "REFERENCES",
            format!(
                "CREATE TABLE {PROBE} (x INT, x INT, FOREIGN KEY (x) REFERENCES {PROBE}_parent (x))"
            ),
        ),
        (
            "TRIGGER",
            format!(
                "CREATE TRIGGER {PROBE}_t BEFORE INSERT ON {PROBE} FOR EACH ROW SET @whitestar_probe = 1"
            ),
        ),
    ]
}

enum Probe {
    Allowed,
    /// The permission the server named (or the one probed, if it named none we know).
    Denied(String),
    /// Binary logging is on and the account may not create triggers under it.
    BinlogTriggers,
}

fn mysql_probe_result(probed: &str, result: Result<(), sqlx::Error>) -> Result<Probe, DbError> {
    let e = match result {
        Ok(()) => return Ok(Probe::Allowed),
        Err(e) => e,
    };
    let Some(number) = e
        .as_database_error()
        .and_then(|d| d.try_downcast_ref::<MySqlDatabaseError>())
        .map(MySqlDatabaseError::number)
    else {
        return Err(e.into());
    };
    Ok(match number {
        // Table, column, or database access denied: "<PRIVILEGE> command denied to user ...".
        1142 | 1143 | 1044 => {
            let message = e.to_string().to_ascii_uppercase();
            let named = MYSQL_PRIVILEGES
                .iter()
                .find(|p| message.contains(&format!("{p} COMMAND DENIED")));
            Probe::Denied(named.copied().unwrap_or(probed).to_string())
        }
        // "You do not have the SUPER privilege and binary logging is enabled", or
        // "Access denied; you need the SUPER privilege".
        1419 | 1227 if probed == "TRIGGER" => Probe::BinlogTriggers,
        _ => Probe::Allowed,
    })
}

async fn mysql(pool: &MySqlPool) -> Result<Option<PermissionProblem>, DbError> {
    use sqlx::Executor as _;
    let row = sqlx::query(
        "SELECT CURRENT_USER() AS account, DATABASE() AS db, \
         (SELECT COUNT(*) FROM information_schema.TABLES \
          WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME LIKE '\\_whitestar\\_access\\_probe%') AS taken",
    )
    .fetch_one(pool)
    .await?;
    let account: String = row.try_get("account").map_err(DbError::from)?;
    let database: String = row
        .try_get::<Option<String>, _>("db")
        .map_err(DbError::from)?
        .unwrap_or_default();
    let taken: i64 = row.try_get("taken").map_err(DbError::from)?;
    if taken > 0 {
        // Someone made a table with the probe's name: the probes could touch it.
        return Ok(None);
    }

    let mut missing: Vec<String> = Vec::new();
    let mut binlog = false;
    for (privilege, sql) in mysql_probes() {
        // Text protocol: CREATE TRIGGER can't be a prepared statement.
        let result = pool.execute(sqlx::AssertSqlSafe(sql)).await.map(|_| ());
        match mysql_probe_result(privilege, result)? {
            Probe::Allowed => {}
            Probe::Denied(p) => {
                if !missing.contains(&p) {
                    missing.push(p);
                }
            }
            Probe::BinlogTriggers => binlog = true,
        }
    }
    missing.sort_by_key(|p| MYSQL_PRIVILEGES.iter().position(|q| q == p));
    if missing.is_empty() && !binlog {
        return Ok(None);
    }

    let (user, host) = account.rsplit_once('@').unwrap_or((account.as_str(), "%"));
    let grantee = format!(
        "'{}'@'{}'",
        user.replace('\'', "''"),
        host.replace('\'', "''")
    );
    let mut message = Vec::new();
    let mut fix = Vec::new();
    if !missing.is_empty() {
        message.push(format!(
            "The account {account} can't set White Star Calibration up in {database}: it doesn't have the {} permission{} on that database.",
            list(&missing),
            if missing.len() == 1 { "" } else { "s" }
        ));
        fix.push(format!(
            "GRANT {} ON `{}`.* TO {grantee};",
            MYSQL_PRIVILEGES.join(", "),
            database.replace('`', "``")
        ));
    }
    if binlog {
        missing.push("SUPER".into());
        message.push(
            "The server has binary logging on, so creating White Star Calibration's audit triggers \
             needs the SUPER privilege, or the server setting log_bin_trust_function_creators = 1 \
             (also add it to the server's configuration file so it lasts after a restart)."
                .into(),
        );
        fix.push("SET GLOBAL log_bin_trust_function_creators = 1;".into());
    }
    Ok(Some(PermissionProblem {
        missing,
        message: message.join(" "),
        fix: Some(fix.join("\n")),
    }))
}

// ---------------------------------------------------------------------------
// PostgreSQL
// ---------------------------------------------------------------------------

async fn postgres(pool: &PgPool) -> Result<Option<PermissionProblem>, DbError> {
    // Tables, the trigger function, and the migrations table go in the first schema on
    // the search path. The account owns what it creates, so that covers triggers too.
    let row = sqlx::query(
        "SELECT current_user::text AS account, quote_ident(current_user) AS grantee, \
         current_database()::text AS db, current_schema()::text AS schema, \
         COALESCE(has_schema_privilege(current_schema(), 'USAGE'), FALSE) AS can_use, \
         COALESCE(has_schema_privilege(current_schema(), 'CREATE'), FALSE) AS can_create",
    )
    .fetch_one(pool)
    .await?;
    let get = |c: &str| row.try_get::<Option<String>, _>(c).map_err(DbError::from);
    let account = get("account")?.unwrap_or_default();
    let grantee = get("grantee")?.unwrap_or_default();
    let database = get("db")?.unwrap_or_default();
    let Some(schema) = get("schema")? else {
        return Ok(Some(PermissionProblem {
            missing: vec!["schema".into()],
            message: format!(
                "The account {account} has no schema to create White Star Calibration's tables in: \
                 its search_path names no schema that exists in {database}."
            ),
            fix: Some(format!("ALTER ROLE {grantee} SET search_path = public;")),
        }));
    };
    let can_use: bool = row.try_get("can_use").map_err(DbError::from)?;
    let can_create: bool = row.try_get("can_create").map_err(DbError::from)?;
    let missing: Vec<String> = [("USAGE", can_use), ("CREATE", can_create)]
        .into_iter()
        .filter(|(_, ok)| !ok)
        .map(|(p, _)| p.to_string())
        .collect();
    if missing.is_empty() {
        return Ok(None);
    }
    let quoted_schema = format!("\"{}\"", schema.replace('"', "\"\""));
    Ok(Some(PermissionProblem {
        message: format!(
            "The account {account} can't set White Star Calibration up in {database}: it doesn't have the {} permission{} on the schema {schema}. \
             (PostgreSQL 15 and later no longer let every account create tables in the public schema.)",
            list(&missing),
            if missing.len() == 1 { "" } else { "s" }
        ),
        missing,
        fix: Some(format!(
            "GRANT USAGE, CREATE ON SCHEMA {quoted_schema} TO {grantee};"
        )),
    }))
}

// ---------------------------------------------------------------------------
// SQL Server
// ---------------------------------------------------------------------------

async fn sql_server(
    pool: &std::sync::Arc<mssql::Pool>,
) -> Result<Option<PermissionProblem>, DbError> {
    let mut conn = pool.get().await?;
    let rows = conn
        .query(
            "SELECT USER_NAME() AS account, DB_NAME() AS db, SCHEMA_NAME() AS sch, \
             HAS_PERMS_BY_NAME(DB_NAME(), 'DATABASE', 'CREATE TABLE') AS create_table, \
             HAS_PERMS_BY_NAME(SCHEMA_NAME(), 'SCHEMA', 'ALTER') AS alter_schema, \
             HAS_PERMS_BY_NAME(SCHEMA_NAME(), 'SCHEMA', 'SELECT') AS sel, \
             HAS_PERMS_BY_NAME(SCHEMA_NAME(), 'SCHEMA', 'INSERT') AS ins, \
             HAS_PERMS_BY_NAME(SCHEMA_NAME(), 'SCHEMA', 'UPDATE') AS upd, \
             HAS_PERMS_BY_NAME(SCHEMA_NAME(), 'SCHEMA', 'DELETE') AS del, \
             HAS_PERMS_BY_NAME(SCHEMA_NAME(), 'SCHEMA', 'REFERENCES') AS refs",
            vec![],
        )
        .await?;
    let Some(row) = rows.first() else {
        return Ok(None);
    };
    let text = |c: &str| mssql::read_text(row, c).map(Option::unwrap_or_default);
    let account = text("account")?;
    let database = text("db")?;
    let schema = text("sch")?;
    let mut missing = Vec::new();
    for (name, col) in [
        ("CREATE TABLE", "create_table"),
        ("ALTER", "alter_schema"),
        ("SELECT", "sel"),
        ("INSERT", "ins"),
        ("UPDATE", "upd"),
        ("DELETE", "del"),
        ("REFERENCES", "refs"),
    ] {
        if mssql::read_int(row, col)?.unwrap_or(0) != 1 {
            missing.push(name.to_string());
        }
    }
    if missing.is_empty() {
        return Ok(None);
    }
    let user = format!("[{}]", account.replace(']', "]]"));
    let quoted_schema = format!("[{}]", schema.replace(']', "]]"));
    Ok(Some(PermissionProblem {
        message: format!(
            "The account {account} can't set White Star Calibration up in {database}: it doesn't have the {} permission{} (on the database for CREATE TABLE, on the schema {schema} for the rest).",
            list(&missing),
            if missing.len() == 1 { "" } else { "s" }
        ),
        missing,
        fix: Some(format!(
            "GRANT CREATE TABLE TO {user};\nGRANT ALTER, SELECT, INSERT, UPDATE, DELETE, REFERENCES ON SCHEMA::{quoted_schema} TO {user};"
        )),
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lists_read_naturally() {
        let names = |v: &[&str]| v.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        assert_eq!(list(&names(&["CREATE"])), "CREATE");
        assert_eq!(list(&names(&["CREATE", "TRIGGER"])), "CREATE and TRIGGER");
        assert_eq!(
            list(&names(&["CREATE", "ALTER", "TRIGGER"])),
            "CREATE, ALTER and TRIGGER"
        );
    }

    #[test]
    fn sentence_puts_the_fix_on_one_line() {
        let p = PermissionProblem {
            missing: vec!["CREATE".into()],
            message: "Missing CREATE.".into(),
            fix: Some("GRANT A;\nGRANT B;".into()),
        };
        assert_eq!(
            p.sentence(),
            "Missing CREATE. A database administrator can fix it with: GRANT A; GRANT B;"
        );
    }
}
