use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex, RwLock};
use std::time::{Duration, Instant};

use chrono::{DateTime, Utc};
use serde::Serialize;
use ts_rs::TS;

use whitestar_core::Store;
use whitestar_core::auth::User;
use whitestar_core::model::AppSettings;

use crate::config::{self, AppConfig};

/// How long an administrator's sign-in on the sign-in screen unlocks the connection
/// settings for.
const CONNECTION_RIGHTS_FOR: Duration = Duration::from_secs(10 * 60);

/// Opens the database `config` points to. A SQLite file that doesn't exist is only
/// created when `create_missing_file` is set (on first run); otherwise a missing file is
/// reported, so a moved or deleted database never silently becomes a new empty one.
pub async fn open_configured(
    config: &AppConfig,
    create_missing_file: bool,
) -> (String, Result<Arc<dyn Store>, String>) {
    match config.effective_database() {
        Ok(database) => {
            let description = database.describe();
            if let whitestar_store::DatabaseConfig::Sqlite { path } = &database
                && !create_missing_file
                && !Path::new(path).exists()
            {
                return (
                    description,
                    Err(format!(
                        "The database file {path} is missing. If it was moved, choose where it is now; \
                         to start over, create a new one."
                    )),
                );
            }
            let store = whitestar_store::open(&database)
                .await
                .map_err(|e| e.to_string());
            (description, store)
        }
        Err(message) => (
            format!(
                "shared settings file {}",
                config.shared_settings_file.as_deref().unwrap_or_default()
            ),
            Err(message),
        ),
    }
}

/// The signed-in user on this computer. Lives only in memory: closing the app signs out.
#[derive(Debug, Clone)]
pub struct Session {
    pub user: User,
    /// The id of this computer's session in the database. When the account's current
    /// session there has another id, the account signed in on another computer.
    pub session_id: String,
    pub last_activity: Instant,
    pub locked: bool,
    /// When this computer last told the database it's still here (for the Users page).
    pub last_checked_in: Instant,
}

/// Why this computer was signed out: the account signed in on another computer, or an
/// administrator signed it out. Shown on the sign-in screen until someone signs in here
/// again.
#[derive(Debug, Clone, Serialize, TS)]
#[ts(export)]
pub struct SignedOutElsewhere {
    pub username: String,
    /// The other computer's name or IP address, if known.
    pub computer: Option<String>,
    /// The administrator who signed the account out from the Users page, when that's why.
    pub by_administrator: Option<String>,
    /// When the account signed in elsewhere, or was signed out.
    pub at: DateTime<Utc>,
}

/// The database in use. Replaced as a whole when an admin changes the connection.
#[derive(Clone)]
pub struct Connection {
    /// Credential-free description of the configured database.
    pub description: String,
    /// The open database, or why it could not be opened. The app still starts
    /// on failure so the UI can show the problem instead of crashing.
    pub store: Result<Arc<dyn Store>, String>,
}

/// Shared state handed to every command.
pub struct AppState {
    pub config_path: PathBuf,
    connection: RwLock<Connection>,
    pub session: Mutex<Option<Session>>,
    /// Cached from the database settings so idle checks don't need a query.
    pub idle_lock_minutes: AtomicU32,
    /// Until when an administrator who signed in on the sign-in screen may change the
    /// connection without a session.
    connection_rights_until: Mutex<Option<Instant>>,
    pub signed_out_elsewhere: Mutex<Option<SignedOutElsewhere>>,
}

impl AppState {
    pub async fn initialize(config_dir: &Path, data_dir: &Path) -> Self {
        // Only a brand-new install creates its database file.
        let first_run = !config_dir.join(config::CONFIG_FILE).exists();
        let (config, config_path) = match config::load_or_create(config_dir, data_dir) {
            Ok(loaded) => loaded,
            Err(message) => {
                return Self::new(
                    config_dir.join(config::CONFIG_FILE),
                    "unknown (config file problem)".into(),
                    Err(message),
                );
            }
        };
        let (description, store) = open_configured(&config, first_run).await;
        let state = Self::new(config_path, description, store);
        state.refresh_idle_lock().await;
        state
    }

    pub fn new(
        config_path: PathBuf,
        description: String,
        store: Result<Arc<dyn Store>, String>,
    ) -> Self {
        Self {
            config_path,
            connection: RwLock::new(Connection { description, store }),
            session: Mutex::new(None),
            idle_lock_minutes: AtomicU32::new(AppSettings::DEFAULT_IDLE_LOCK_MINUTES),
            connection_rights_until: Mutex::new(None),
            signed_out_elsewhere: Mutex::new(None),
        }
    }

    /// Lets the connection be changed from the sign-in screen for a while.
    pub fn grant_connection_rights(&self) {
        *self
            .connection_rights_until
            .lock()
            .unwrap_or_else(|p| p.into_inner()) = Some(Instant::now() + CONNECTION_RIGHTS_FOR);
    }

    pub fn has_connection_rights(&self) -> bool {
        self.connection_rights_until
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .is_some_and(|until| Instant::now() < until)
    }

    /// Tries the configured database again after it couldn't be opened (the server was
    /// down, the share unreachable). Does nothing while a database is open.
    pub async fn retry_connection(&self) {
        if self.store().is_ok() {
            return;
        }
        let dir = self.config_path.parent().unwrap_or(Path::new("."));
        let (description, store) = match config::load_or_create(dir, dir) {
            Ok((config, _)) => open_configured(&config, false).await,
            Err(message) => (self.connection().description, Err(message)),
        };
        *self.connection.write().unwrap_or_else(|p| p.into_inner()) =
            Connection { description, store };
        self.refresh_idle_lock().await;
    }

    pub fn connection(&self) -> Connection {
        self.connection
            .read()
            .unwrap_or_else(|p| p.into_inner())
            .clone()
    }

    pub fn store(&self) -> Result<Arc<dyn Store>, String> {
        self.connection().store
    }

    /// Switches to another database. Whoever was signed in is signed out, since
    /// accounts belong to a database.
    pub async fn replace_connection(&self, description: String, store: Arc<dyn Store>) {
        *self.connection.write().unwrap_or_else(|p| p.into_inner()) = Connection {
            description,
            store: Ok(store),
        };
        self.with_session(|slot| *slot = None);
        *self
            .connection_rights_until
            .lock()
            .unwrap_or_else(|p| p.into_inner()) = None;
        self.refresh_idle_lock().await;
    }

    async fn refresh_idle_lock(&self) {
        let minutes = match self.store() {
            Ok(store) => store.settings().await.ok().map(|s| s.idle_lock_minutes),
            Err(_) => None,
        };
        self.set_idle_lock_minutes(minutes.unwrap_or(AppSettings::DEFAULT_IDLE_LOCK_MINUTES));
    }

    pub fn idle_timeout(&self) -> Duration {
        Duration::from_secs(u64::from(self.idle_lock_minutes.load(Ordering::Relaxed)) * 60)
    }

    pub fn set_idle_lock_minutes(&self, minutes: u32) {
        self.idle_lock_minutes.store(minutes, Ordering::Relaxed);
    }

    pub fn set_signed_out_elsewhere(&self, value: Option<SignedOutElsewhere>) {
        *self
            .signed_out_elsewhere
            .lock()
            .unwrap_or_else(|p| p.into_inner()) = value;
    }

    pub fn signed_out_elsewhere(&self) -> Option<SignedOutElsewhere> {
        self.signed_out_elsewhere
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .clone()
    }

    /// Runs `f` with the session slot locked. Never hold this across an `.await`.
    pub fn with_session<R>(&self, f: impl FnOnce(&mut Option<Session>) -> R) -> R {
        let mut guard = self
            .session
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        f(&mut guard)
    }
}
