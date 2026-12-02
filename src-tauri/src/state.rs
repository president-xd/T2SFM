use crate::error::{AppError, AppResult};
use rusqlite::Connection;
use serde::Serialize;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Instant;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionUser {
    pub id: String,
    pub username: String,
    pub full_name: String,
    pub role: String,
    /// Campus the user is assigned to; empty = all campuses.
    pub home_campus: String,
    /// Campus currently being worked on (chosen with the campus switcher).
    pub campus_id: String,
}

impl SessionUser {
    pub fn all_campuses(&self) -> bool {
        self.home_campus.is_empty()
    }
}

pub fn role_rank(role: &str) -> u8 {
    match role {
        "admin" => 3,
        "accountant" => 2,
        "viewer" => 1,
        _ => 0,
    }
}

pub const ADMIN: &str = "admin";
pub const ACCOUNTANT: &str = "accountant";
pub const VIEWER: &str = "viewer";

pub struct AppState {
    pub db: Mutex<Connection>,
    pub session: Mutex<Option<SessionUser>>,
    pub data_dir: PathBuf,
    pub sync: Arc<crate::sync::SyncShared>,
    /// Set after the school's access token was entered, allows a password reset.
    pub reset_ok: Mutex<Option<Instant>>,
    /// Set at startup when the data file on this computer is damaged.
    pub recovery: Mutex<Option<String>>,
}

impl AppState {
    pub fn conn(&self) -> MutexGuard<'_, Connection> {
        self.db.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub fn user(&self) -> AppResult<SessionUser> {
        if self.recovery.lock().unwrap_or_else(|e| e.into_inner()).is_some() {
            return Err(AppError::msg("The data on this computer needs to be recovered first."));
        }
        self.session
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
            .ok_or(AppError::NotLoggedIn)
    }

    /// Current user, if their role is at least `min_role`.
    pub fn require(&self, min_role: &str) -> AppResult<SessionUser> {
        let u = self.user()?;
        if role_rank(&u.role) < role_rank(min_role) {
            return Err(AppError::Forbidden);
        }
        if u.campus_id.is_empty() {
            return Err(AppError::msg("Please choose a campus first."));
        }
        Ok(u)
    }

    pub fn set_session(&self, user: Option<SessionUser>) {
        *self.session.lock().unwrap_or_else(|e| e.into_inner()) = user;
    }
}
