//! Copying all data from one database to another (SQLite to a server, or back).

use whitestar_core::audit::WriteContext;
use whitestar_core::model::AuditAction;
use whitestar_core::transfer::{CopyReport, TableCopy};
use whitestar_core::{Error, Result, Store};

use std::path::{Path, PathBuf};

use crate::DatabaseConfig;
use crate::store::SqlStore;
use crate::transfer::label;

/// Copies every row from `source` into the empty database `target`, keeping ids,
/// then checks that each table's row count matches. The copy is audited on both
/// sides. `source_name` and `target_name` are credential-free descriptions.
///
/// The import runs in one transaction, so a failure leaves the target unchanged.
/// Nobody should be editing the source while it runs.
pub async fn copy_database(
    source: &dyn Store,
    target: &dyn Store,
    ctx: &WriteContext,
    source_name: &str,
    target_name: &str,
) -> Result<CopyReport> {
    let tables = copy_rows(source, target).await?;
    let rows: i64 = tables.iter().map(|t| t.copied_rows).sum();
    source
        .record_data_copy(
            ctx,
            AuditAction::Export,
            &format!("Copied all data ({rows} rows) to {target_name}"),
        )
        .await?;
    target
        .record_data_copy(
            ctx,
            AuditAction::Import,
            &format!("Copied all data ({rows} rows) from {source_name}"),
        )
        .await?;

    Ok(CopyReport {
        source: source_name.to_string(),
        target: target_name.to_string(),
        tables,
    })
}

/// Added to a backup's file name while it's being written.
pub(crate) const BACKUP_IN_PROGRESS: &str = ".partial";

/// Backs everything in `source` up to a new SQLite file at `path`, replacing any file
/// already there, and notes the time in `source` for the backup reminder.
///
/// The copy is made in a file beside `path` and moved into place only once its row
/// counts check out, so a failed backup leaves an existing file at `path` as it was.
pub async fn back_up_to_sqlite(
    source: &dyn Store,
    ctx: &WriteContext,
    source_name: &str,
    path: &Path,
) -> Result<CopyReport> {
    let file_name = path
        .file_name()
        .ok_or_else(|| Error::validation("path", "Choose a file to back up to."))?
        .to_string_lossy()
        .into_owned();
    let partial = path.with_file_name(format!("{file_name}{BACKUP_IN_PROGRESS}"));
    remove_sqlite_files(&partial)
        .map_err(|e| Error::Database(format!("Couldn't write to {}: {e}", partial.display())))?;

    let target_config = DatabaseConfig::Sqlite {
        path: partial.display().to_string(),
    };
    let target = SqlStore::open(&target_config).await?;
    let copied = async {
        let tables = copy_rows(source, &target).await?;
        let rows: i64 = tables.iter().map(|t| t.copied_rows).sum();
        target
            .record_data_copy(
                ctx,
                AuditAction::Import,
                &format!("Backup of all data ({rows} rows) from {source_name}"),
            )
            .await?;
        Ok::<_, Error>((tables, rows))
    }
    .await;
    target.close().await;
    let (tables, rows) = match copied {
        Ok(done) => done,
        Err(e) => {
            remove_sqlite_files(&partial).ok();
            return Err(e);
        }
    };
    // Written without a write-ahead log (see `sqlite_pool`), so this is only a safeguard:
    // with one beside it, the file alone wouldn't be the whole backup.
    if sidecar(&partial, "-wal").exists() {
        remove_sqlite_files(&partial).ok();
        return Err(Error::Database(
            "The backup file couldn't be finished. Try again, or choose another folder.".into(),
        ));
    }
    remove_sqlite_files(path).map_err(|_| {
        Error::Conflict(format!(
            "{} is in use, so it can't be replaced. Choose another file name.",
            path.display()
        ))
    })?;
    std::fs::rename(&partial, path).map_err(|e| {
        Error::Database(format!(
            "Couldn't save the backup as {}: {e}",
            path.display()
        ))
    })?;

    let target_name = format!("SQLite file {}", path.display());
    source
        .record_backup(
            ctx,
            &format!("Backed up all data ({rows} rows) to {target_name}"),
        )
        .await?;
    Ok(CopyReport {
        source: source_name.to_string(),
        target: target_name,
        tables,
    })
}

/// `path` with `suffix` added, e.g. `backup.db-wal`.
fn sidecar(path: &Path, suffix: &str) -> PathBuf {
    let mut name = path.as_os_str().to_owned();
    name.push(suffix);
    PathBuf::from(name)
}

/// Deletes a SQLite file and its journal files, where they exist.
fn remove_sqlite_files(path: &Path) -> std::io::Result<()> {
    for file in [
        sidecar(path, "-wal"),
        sidecar(path, "-shm"),
        sidecar(path, "-journal"),
        path.to_path_buf(),
    ] {
        match std::fs::remove_file(&file) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e),
            _ => {}
        }
    }
    Ok(())
}

/// Copies every row and checks each table's count in the target.
async fn copy_rows(source: &dyn Store, target: &dyn Store) -> Result<Vec<TableCopy>> {
    let data = source.export_data().await?;
    target.import_data(&data).await?;

    let target_counts = target.table_counts().await?;
    let mut tables = Vec::with_capacity(data.tables.len());
    for t in &data.tables {
        let copied = target_counts
            .iter()
            .find(|c| c.table == t.table)
            .map_or(0, |c| c.rows);
        let expected = t.rows.len() as i64;
        if copied != expected {
            return Err(Error::Database(format!(
                "Verification failed: {} has {expected} rows in the source but {copied} in the target.",
                label(&t.table)
            )));
        }
        tables.push(TableCopy {
            table: t.table.clone(),
            label: label(&t.table),
            source_rows: expected,
            copied_rows: copied,
        });
    }
    Ok(tables)
}
