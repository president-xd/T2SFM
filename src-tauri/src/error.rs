use serde::{Serialize, Serializer};

#[derive(Debug, thiserror::Error)]
pub enum AppError {
    #[error("{0}")]
    Msg(String),
    #[error("Please sign in first.")]
    NotLoggedIn,
    #[error("You do not have permission to do this.")]
    Forbidden,
    #[error("Database error: {0}")]
    Db(#[from] rusqlite::Error),
    #[error("Network error: {0}")]
    Http(#[from] reqwest::Error),
    #[error("File error: {0}")]
    Io(#[from] std::io::Error),
    #[error("Data error: {0}")]
    Json(#[from] serde_json::Error),
}

impl AppError {
    pub fn msg(s: impl Into<String>) -> Self {
        AppError::Msg(s.into())
    }
}

// Errors cross the IPC boundary as plain strings the UI can show directly.
impl Serialize for AppError {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(&self.to_string())
    }
}

pub type AppResult<T> = Result<T, AppError>;

macro_rules! bail {
    ($($arg:tt)*) => { return Err($crate::error::AppError::Msg(format!($($arg)*))) };
}
pub(crate) use bail;
