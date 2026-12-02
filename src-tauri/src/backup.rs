//! Backups and crash recovery.
//!
//! Automatic copies on every computer (in addition to the online copies, see sync.rs):
//! * `backups/latest.db`  refreshed a few minutes after any change and when the app closes
//!   (the "recent changes" copy);
//! * `backups/daily/fee-data-YYYY-MM-DD.db`  one per day, taken the first time the app runs that
//!   day, i.e. the data as it was at the end of the previous working day. The newest 30 are kept.
//! * Optionally the same files are also copied to an extra folder (USB or another drive).
//!
//! Every copy is written to a temporary file first and then renamed, so a crash or power cut
//! while backing up can never leave a half-written backup behind.

use crate::db::{self, change_seq, log, meta_get, meta_set};
use crate::error::{bail, AppResult};
use crate::state::{AppState, SessionUser, ACCOUNTANT, ADMIN};
use rusqlite::Connection;
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager, State};

const KEEP_DAILY: usize = 30;

fn backups_dir(state: &AppState) -> PathBuf {
    state.data_dir.join("backups")
}

fn daily_dir(state: &AppState) -> PathBuf {
    backups_dir(state).join("daily")
}

/// Consistent copy of the open database written atomically to `target`.
fn write_copy(conn: &Connection, target: &Path, strip_private: bool) -> AppResult<()> {
    if let Some(dir) = target.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let tmp = target.with_extension(format!("tmp-{}", db::new_id()));
    conn.execute("VACUUM INTO ?1", [tmp.to_string_lossy().to_string()])?;
    {
        let c = Connection::open(&tmp)?;
        c.execute_batch("PRAGMA journal_mode = DELETE;")?;
        if strip_private {
            c.execute_batch("DELETE FROM sync_meta;")?;
        }
        if !db::healthy(&c) {
            drop(c);
            let _ = std::fs::remove_file(&tmp);
            bail!("The backup copy failed its check and was not saved.");
        }
    }
    std::fs::rename(&tmp, target)?;
    Ok(())
}

fn extra_folder(conn: &Connection) -> Option<PathBuf> {
    meta_get(conn, "backup_folder").ok().flatten().filter(|s| !s.trim().is_empty()).map(PathBuf::from)
}

/// Refresh the "latest" copy (and the extra folder copy).
pub fn save_latest(state: &AppState) -> AppResult<()> {
    let conn = state.conn();
    if crate::auth::user_count(&conn)? == 0 {
        return Ok(());
    }
    let seq = change_seq(&conn)?;
    write_copy(&conn, &backups_dir(state).join("latest.db"), false)?;
    if let Some(dir) = extra_folder(&conn) {
        let _ = write_copy(&conn, &dir.join("SmartSchoolFees-latest.db"), false);
    }
    meta_set(&conn, "backup_latest_seq", &seq.to_string())?;
    meta_set(&conn, "backup_latest_at", &db::now_ms().to_string())?;
    Ok(())
}

/// Take today's daily copy if it does not exist yet, and keep only the newest 30.
pub fn save_daily(state: &AppState) -> AppResult<()> {
    let conn = state.conn();
    if crate::auth::user_count(&conn)? == 0 {
        return Ok(());
    }
    let name = format!("fee-data-{}.db", db::today());
    let target = daily_dir(state).join(&name);
    if target.exists() {
        return Ok(());
    }
    write_copy(&conn, &target, false)?;
    if let Some(dir) = extra_folder(&conn) {
        let _ = write_copy(&conn, &dir.join("daily").join(&name), false);
    }
    drop(conn);
    prune(&daily_dir(state));
    Ok(())
}

fn prune(dir: &Path) {
    let Ok(rd) = std::fs::read_dir(dir) else { return };
    let mut files: Vec<PathBuf> = rd
        .filter_map(|e| e.ok().map(|e| e.path()))
        .filter(|p| p.file_name().map(|n| n.to_string_lossy().starts_with("fee-data-")).unwrap_or(false))
        .collect();
    files.sort();
    while files.len() > KEEP_DAILY {
        let _ = std::fs::remove_file(files.remove(0));
    }
}

/// Background job: daily copy at start-up and once a day, latest copy a few minutes after changes.
pub fn spawn_backup_loop(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_secs(20)).await;
        loop {
            {
                let state = app.state::<AppState>();
                if state.recovery.lock().unwrap_or_else(|e| e.into_inner()).is_none() {
                    let _ = save_daily(&state);
                    let pending = {
                        let conn = state.conn();
                        let seq = change_seq(&conn).unwrap_or(0);
                        let saved: i64 = meta_get(&conn, "backup_latest_seq").ok().flatten().and_then(|v| v.parse().ok()).unwrap_or(-1);
                        seq != saved
                    };
                    if pending {
                        let _ = save_latest(&state);
                    }
                }
            }
            tokio::time::sleep(Duration::from_secs(180)).await;
        }
    });
}

// ---------------- listing / restore ----------------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalBackup {
    pub path: String,
    /// latest | daily | safety | extra
    pub kind: String,
    pub modified_at: i64,
    pub size: u64,
}

fn describe(path: PathBuf, kind: &str) -> Option<LocalBackup> {
    let md = std::fs::metadata(&path).ok()?;
    let modified_at = md.modified().ok()?.duration_since(UNIX_EPOCH).ok()?.as_millis() as i64;
    Some(LocalBackup { path: path.to_string_lossy().to_string(), kind: kind.into(), modified_at, size: md.len() })
}

fn list_inner(state: &AppState) -> Vec<LocalBackup> {
    let mut out = Vec::new();
    if let Some(b) = describe(backups_dir(state).join("latest.db"), "latest") {
        out.push(b);
    }
    for (dir, kind) in [(daily_dir(state), "daily"), (backups_dir(state), "safety")] {
        if let Ok(rd) = std::fs::read_dir(&dir) {
            for e in rd.flatten() {
                let p = e.path();
                let name = p.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
                if p.extension().map(|x| x == "db").unwrap_or(false) && name != "latest.db" {
                    if let Some(b) = describe(p, kind) {
                        out.push(b);
                    }
                }
            }
        }
    }
    out.sort_by(|a, b| b.modified_at.cmp(&a.modified_at));
    out
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupInfo {
    pub backups: Vec<LocalBackup>,
    pub extra_folder: String,
    pub data_folder: String,
}

#[tauri::command]
pub async fn backup_info(state: State<'_, AppState>) -> AppResult<BackupInfo> {
    state.require(ACCOUNTANT)?;
    Ok(BackupInfo {
        backups: list_inner(&state),
        extra_folder: extra_folder(&state.conn()).map(|p| p.to_string_lossy().to_string()).unwrap_or_default(),
        data_folder: state.data_dir.to_string_lossy().to_string(),
    })
}

#[tauri::command]
pub async fn backup_now(state: State<'_, AppState>) -> AppResult<()> {
    let me = state.require(ACCOUNTANT)?;
    save_latest(&state)?;
    save_daily(&state)?;
    log(&state.conn(), &me, "Made a backup", "")?;
    Ok(())
}

#[tauri::command]
pub async fn set_backup_folder(state: State<'_, AppState>, folder: String) -> AppResult<()> {
    let me = state.require(ADMIN)?;
    let conn = state.conn();
    if folder.trim().is_empty() {
        db::meta_del(&conn, "backup_folder")?;
    } else {
        let dir = PathBuf::from(folder.trim());
        std::fs::create_dir_all(&dir)?;
        write_copy(&conn, &dir.join("SmartSchoolFees-latest.db"), false)?;
        meta_set(&conn, "backup_folder", folder.trim())?;
    }
    log(&conn, &me, "Changed the extra backup folder", folder.trim())?;
    Ok(())
}

/// Save a complete copy of the data to a file the user chose.
#[tauri::command]
pub async fn backup_export(state: State<'_, AppState>, path: String) -> AppResult<()> {
    let me = state.require(ACCOUNTANT)?;
    let conn = state.conn();
    let target = PathBuf::from(&path);
    if target.exists() {
        std::fs::remove_file(&target)?;
    }
    write_copy(&conn, &target, true)?;
    log(&conn, &me, "Saved a backup file", &path)?;
    Ok(())
}

/// Restore a backup on purpose: it replaces the data on this computer and, on the next sync,
/// online and on every other connected computer.
#[tauri::command]
pub async fn backup_restore(app: AppHandle, state: State<'_, AppState>, path: String) -> AppResult<()> {
    let me = state.require(ADMIN)?;
    let tmp = prepare_file(&state, &path)?;
    let res = restore_from_path(&state, &tmp, &me, &path);
    let _ = std::fs::remove_file(&tmp);
    res?;
    let _ = app.emit("data-changed", ());
    Ok(())
}

fn prepare_file(state: &AppState, path: &str) -> AppResult<PathBuf> {
    let bytes = std::fs::read(path)?;
    let dir = state.data_dir.join("sync-tmp");
    std::fs::create_dir_all(&dir)?;
    let tmp = dir.join(format!("restore-{}.db", db::new_id()));
    crate::sync::write_db_file(&bytes, &tmp)?;
    Ok(tmp)
}

pub fn restore_from_path(state: &AppState, path: &Path, me: &SessionUser, label: &str) -> AppResult<()> {
    crate::sync::local_safety_copy(state, "before-restore")?;
    {
        let conn = state.conn();
        crate::sync::replace_local(&conn, path)?;
        let gen: i64 = meta_get(&conn, "generation")?.and_then(|g| g.parse().ok()).unwrap_or(1);
        meta_set(&conn, "generation", &(gen + 1).to_string())?;
        meta_set(&conn, "force_push", "1")?;
        log(&conn, me, "Restored a backup", label)?;
    }
    // The restored data may not contain the signed-in account.
    let still_there: i64 = state
        .conn()
        .query_row("SELECT COUNT(*) FROM users WHERE id = ?1 AND deleted = 0 AND active = 1", [&me.id], |r| r.get(0))
        .unwrap_or(0);
    if still_there == 0 {
        state.set_session(None);
    }
    state.sync.notify_now();
    Ok(())
}

// ---------------- crash recovery (before sign-in) ----------------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecoveryInfo {
    pub problem: String,
    pub backups: Vec<LocalBackup>,
    pub cloud_available: bool,
}

#[tauri::command]
pub async fn recovery_info(state: State<'_, AppState>) -> AppResult<RecoveryInfo> {
    let problem = state.recovery.lock().unwrap_or_else(|e| e.into_inner()).clone().unwrap_or_default();
    Ok(RecoveryInfo {
        problem,
        backups: list_inner(&state),
        cloud_available: crate::sync::link(&state).is_some(),
    })
}

/// Bring back data from a local backup into the fresh database. Afterwards the normal
/// online sync merges in anything newer that is stored there.
#[tauri::command]
pub async fn recover_from_backup(app: AppHandle, state: State<'_, AppState>, path: String) -> AppResult<()> {
    require_recovery(&state)?;
    let tmp = prepare_file(&state, &path)?;
    {
        let conn = state.conn();
        crate::sync::replace_local(&conn, &tmp)?;
        // Keep this computer's identity and online link from the backup, but force a fresh merge with the online records.
        conn.execute("ATTACH DATABASE ?1 AS r", [tmp.to_string_lossy().to_string()])?;
        let _ = conn.execute_batch(
            "INSERT OR REPLACE INTO main.sync_meta SELECT key, value FROM r.sync_meta
             WHERE key NOT IN ('pushed_seq', 'last_remote_version', 'last_remote_id', 'awaiting_choice', 'force_push', 'backup_latest_seq');",
        );
        let _ = conn.execute("DETACH DATABASE r", []);
        crate::db::log_activity(&conn, "", "", "System", "Recovered data from a backup", &path)?;
    }
    let _ = std::fs::remove_file(&tmp);
    finish_recovery(&app, &state);
    Ok(())
}

/// Bring back the data from the school's online records.
#[tauri::command]
pub async fn recover_from_cloud_cmd(app: AppHandle, state: State<'_, AppState>) -> AppResult<()> {
    require_recovery(&state)?;
    crate::sync::recover_from_cloud(&state).await?;
    finish_recovery(&app, &state);
    Ok(())
}

/// Start again with empty data (only when nothing else is possible).
#[tauri::command]
pub async fn recover_start_fresh(app: AppHandle, state: State<'_, AppState>) -> AppResult<()> {
    require_recovery(&state)?;
    finish_recovery(&app, &state);
    Ok(())
}

fn require_recovery(state: &AppState) -> AppResult<()> {
    if state.recovery.lock().unwrap_or_else(|e| e.into_inner()).is_none() {
        bail!("Nothing needs to be recovered.");
    }
    Ok(())
}

fn finish_recovery(app: &AppHandle, state: &AppState) {
    *state.recovery.lock().unwrap_or_else(|e| e.into_inner()) = None;
    let connected = crate::sync::is_linked(&state.conn());
    state.sync.connected.store(connected, std::sync::atomic::Ordering::SeqCst);
    state.sync.notify_now();
    let _ = app.emit("data-changed", ());
}

/// Open the database at start-up. A damaged file is moved aside (never deleted) and the app
/// starts with an empty database plus a recovery flag, so it can never crash on bad data.
pub fn open_or_quarantine(data_dir: &Path) -> AppResult<(Connection, Option<String>)> {
    let path = data_dir.join("fee-data.db");
    match db::open(&path) {
        Ok(c) if db::healthy(&c) => return Ok((c, None)),
        Ok(c) => drop(c),
        Err(e) if e.to_string().contains("newer version") => {
            let c = Connection::open_in_memory()?;
            db::migrate(&c)?;
            return Ok((c, Some(e.to_string())));
        }
        Err(_) => {}
    }
    let stamp = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
    let damaged = data_dir.join("damaged");
    std::fs::create_dir_all(&damaged)?;
    for suffix in ["", "-wal", "-shm"] {
        let from = data_dir.join(format!("fee-data.db{suffix}"));
        if from.exists() {
            let _ = std::fs::rename(&from, damaged.join(format!("fee-data-{stamp}.db{suffix}")));
        }
    }
    let c = db::open(&path)?;
    Ok((c, Some("The data file on this computer was damaged, most likely by a power cut or a sudden shutdown.".into())))
}
