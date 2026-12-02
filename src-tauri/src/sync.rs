//! Saving the school's records online (a private GitHub repository, see github.rs).
//!
//! Every computer keeps a working copy and syncs it:
//!
//! 1. if the current full copy online changed since we last saw it, download it and merge it
//!    row-by-row (newest `updated_at` wins; tombstones carry deletes);
//! 2. apply the small change files other computers sent since then;
//! 3. send this computer's changes as one small change file, or every few hours a new full copy
//!    (which replaces the change files it contains).
//!
//! Because the merge is a union, a computer never loses its own rows: if two computers save a
//! full copy at the same moment, GitHub accepts only one pointer update and the other computer
//! merges first and tries again. Everything converges.
//!
//! "Generation" handles restores: restoring a backup bumps the generation, and computers that
//! see a higher generation online replace their data instead of merging old rows back.
//!
//! Two tiers of copies are kept online, like on each computer: the current and the previous full
//! copy (recent), and one copy per day for 30 days (a day old and older).

use crate::db::{self, change_seq, meta_del, meta_get, meta_set, SYNC_TABLES};
use crate::error::{bail, AppError, AppResult};
use crate::github::{self, Asset, CloudLink, GitHub, Put};
use crate::state::{AppState, ADMIN};
use flate2::read::GzDecoder;
use flate2::write::GzEncoder;
use rusqlite::{Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, State};

const MIME: &str = "application/gzip";
const APP_NAME: &str = "The Smart School Fees";
/// Online daily copies kept.
const KEEP_DAILY: usize = 30;
/// Full copies kept in the records release: the current one and the one before it.
const KEEP_COPIES: usize = 2;

/// Where in the repository things are kept. Tests use their own names so they never touch the
/// school's real records.
#[derive(Clone, Debug)]
pub struct Space {
    pub state_path: String,
    pub records_tag: String,
    pub daily_tag: String,
    pub proofs_prefix: String,
    pub setup_file: String,
}

impl Space {
    pub fn school() -> Self {
        Space {
            state_path: "school-records.json".into(),
            records_tag: "school-records".into(),
            daily_tag: "daily-copies".into(),
            proofs_prefix: "payment-proofs-".into(),
            setup_file: crate::setup_file::SETUP_FILE_NAME.into(),
        }
    }

    /// A separate place for test runs (FMS_CLOUD_SPACE), so tests never touch the school's records.
    pub fn named(prefix: &str) -> Self {
        let p: String = prefix.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-').collect();
        Space {
            state_path: format!("tests/{p}/school-records.json"),
            records_tag: format!("{p}-records"),
            daily_tag: format!("{p}-daily"),
            proofs_prefix: format!("{p}-proofs-"),
            setup_file: crate::setup_file::SETUP_FILE_NAME.into(),
        }
    }
}

/// The small file in the repository that says which full copy is current.
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct RemoteState {
    pub app: String,
    pub note: String,
    pub generation: i64,
    pub schema: i64,
    pub copy_asset_id: u64,
    pub copy_name: String,
    pub saved_at: String,
    pub saved_by: String,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct SyncStatus {
    /// off | idle | syncing | offline | error | reauth
    pub state: String,
    pub message: String,
    pub last_sync_at: i64,
}

pub struct SyncShared {
    notify: tokio::sync::Notify,
    force: AtomicBool,
    running: tokio::sync::Mutex<()>,
    status: Mutex<SyncStatus>,
    dirty_at: Mutex<Option<Instant>>,
    last_error: Mutex<Option<Instant>>,
    releases: Mutex<HashMap<String, u64>>,
    space: Space,
    link_override: Mutex<Option<CloudLink>>,
    pub connected: AtomicBool,
    pub needs_reauth: AtomicBool,
    pub closing: AtomicBool,
}

impl SyncShared {
    pub fn new(connected: bool) -> Self {
        Self::with_space(connected, Space::school(), None)
    }

    /// Tests: their own place in the repository and their own access token.
    pub fn with_space(connected: bool, space: Space, link: Option<CloudLink>) -> Self {
        SyncShared {
            notify: tokio::sync::Notify::new(),
            force: AtomicBool::new(false),
            running: tokio::sync::Mutex::new(()),
            status: Mutex::new(SyncStatus { state: if connected { "idle" } else { "off" }.into(), message: String::new(), last_sync_at: 0 }),
            dirty_at: Mutex::new(None),
            last_error: Mutex::new(None),
            releases: Mutex::new(HashMap::new()),
            space,
            link_override: Mutex::new(link),
            connected: AtomicBool::new(connected),
            needs_reauth: AtomicBool::new(false),
            closing: AtomicBool::new(false),
        }
    }

    /// Local data changed: send soon (debounced so a burst of edits is one upload).
    pub fn notify_change(&self) {
        let mut d = self.dirty_at.lock().unwrap_or_else(|e| e.into_inner());
        if d.is_none() {
            *d = Some(Instant::now());
        }
        drop(d);
        self.notify.notify_one();
    }

    /// Sync as soon as possible (after connecting, "Save online now").
    pub fn notify_now(&self) {
        self.force.store(true, Ordering::SeqCst);
        self.notify.notify_one();
    }

    fn status(&self) -> SyncStatus {
        self.status.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }

    fn set_status(&self, f: impl FnOnce(&mut SyncStatus)) {
        f(&mut self.status.lock().unwrap_or_else(|e| e.into_inner()));
    }

    fn forget_releases(&self) {
        self.releases.lock().unwrap_or_else(|e| e.into_inner()).clear();
    }
}

// ---------------- which repository, which token ----------------

/// The link this computer uses (a test's own link, a token saved in Settings, or the built-in one).
pub fn link(state: &AppState) -> Option<(CloudLink, &'static str)> {
    if let Some(l) = state.sync.link_override.lock().unwrap_or_else(|e| e.into_inner()).clone() {
        return Some((l, "test"));
    }
    github::active()
}

fn client(state: &AppState) -> AppResult<GitHub> {
    match link(state) {
        Some((l, _)) => GitHub::new(&l),
        None => bail!("CLOUD_SETUP: This computer has no access token for the school's online records yet. An administrator can enter it in Settings, Online copy."),
    }
}

/// True when this computer's data belongs to the repository the active token opens.
pub fn is_linked(conn: &Connection) -> bool {
    let repo = meta_get(conn, "cloud_repo").ok().flatten().unwrap_or_default();
    !repo.is_empty() && github::active().map(|(l, _)| l.repo.eq_ignore_ascii_case(&repo)).unwrap_or(false)
}

async fn release_id(state: &AppState, gh: &GitHub, tag: &str, title: &str) -> AppResult<u64> {
    if let Some(id) = state.sync.releases.lock().unwrap_or_else(|e| e.into_inner()).get(tag).copied() {
        return Ok(id);
    }
    let id = gh.release(tag, title).await?;
    state.sync.releases.lock().unwrap_or_else(|e| e.into_inner()).insert(tag.to_string(), id);
    Ok(id)
}

async fn read_remote(state: &AppState, gh: &GitHub) -> AppResult<Option<(RemoteState, String)>> {
    let Some((bytes, sha)) = gh.get_file(&state.sync.space.state_path).await? else { return Ok(None) };
    match serde_json::from_slice::<RemoteState>(&bytes) {
        Ok(r) if r.copy_asset_id > 0 => Ok(Some((r, sha))),
        _ => bail!(
            "The file {} in the school's repository was changed by hand and can no longer be read. Please put back its previous version on GitHub.",
            state.sync.space.state_path
        ),
    }
}

// ---------------- status ----------------

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct CloudStatus {
    /// An access token exists (built in or saved on this computer).
    pub configured: bool,
    /// built-in | saved | test | ""
    pub source: String,
    pub has_built_in: bool,
    pub repo: String,
    pub token_hint: String,
    pub connected: bool,
    pub needs_reauth: bool,
    pub needs_choice: bool,
    pub repo_url: String,
    pub pending: bool,
    pub sync: SyncStatus,
}

pub fn cloud_status(state: &AppState) -> AppResult<CloudStatus> {
    let l = link(state);
    let conn = state.conn();
    let repo = l.as_ref().map(|(l, _)| l.repo.clone()).unwrap_or_default();
    Ok(CloudStatus {
        configured: l.is_some(),
        source: l.as_ref().map(|(_, s)| s.to_string()).unwrap_or_default(),
        has_built_in: github::built_in().is_some(),
        token_hint: l.as_ref().map(|(l, _)| l.token_hint()).unwrap_or_default(),
        repo_url: if repo.is_empty() { String::new() } else { format!("https://github.com/{repo}") },
        repo,
        connected: state.sync.connected.load(Ordering::SeqCst),
        needs_reauth: state.sync.needs_reauth.load(Ordering::SeqCst),
        needs_choice: meta_get(&conn, "awaiting_choice")?.is_some(),
        pending: pending_inner(&conn)?,
        sync: state.sync.status(),
    })
}

fn pending_inner(conn: &Connection) -> AppResult<bool> {
    let pushed: i64 = meta_get(conn, "pushed_seq")?.and_then(|v| v.parse().ok()).unwrap_or(-1);
    Ok(change_seq(conn)? != pushed || meta_get(conn, "force_push")?.is_some())
}

pub fn has_pending(app: &AppHandle) -> bool {
    let state = app.state::<AppState>();
    let conn = state.conn();
    pending_inner(&conn).unwrap_or(false)
}

fn emit_status(app: &AppHandle) {
    let state = app.state::<AppState>();
    if let Ok(s) = cloud_status(&state) {
        let _ = app.emit("sync-status", s);
    }
}

// ---------------- background loop ----------------

pub fn spawn_loop(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let mut last_pull: Option<Instant> = None;
        loop {
            let shared = app.state::<AppState>().sync.clone();
            let _ = tokio::time::timeout(Duration::from_secs(5), shared.notify.notified()).await;
            if !shared.connected.load(Ordering::SeqCst) || shared.closing.load(Ordering::SeqCst) {
                continue;
            }
            if meta_get(&app.state::<AppState>().conn(), "awaiting_choice").ok().flatten().is_some() {
                continue;
            }
            let force = shared.force.swap(false, Ordering::SeqCst);
            if shared.needs_reauth.load(Ordering::SeqCst) && !force {
                continue;
            }
            let backoff = shared.last_error.lock().unwrap_or_else(|e| e.into_inner()).map(|t| t.elapsed() < Duration::from_secs(30)).unwrap_or(false);
            let dirty_ready = has_pending(&app)
                && shared.dirty_at.lock().unwrap_or_else(|e| e.into_inner()).map(|t| t.elapsed() >= Duration::from_secs(4)).unwrap_or(true);
            let pull_due = last_pull.map(|t| t.elapsed() >= Duration::from_secs(60)).unwrap_or(true);
            if force || (!backoff && (dirty_ready || pull_due)) {
                let _ = run_sync(&app).await;
                last_pull = Some(Instant::now());
            }
        }
    });
}

/// One full sync round. Emits `sync-status`, and `data-changed` when other computers' changes arrived.
pub async fn run_sync(app: &AppHandle) -> AppResult<()> {
    let state = app.state::<AppState>();
    let shared = state.sync.clone();
    let _running = shared.running.lock().await;
    shared.set_status(|s| {
        s.state = "syncing".into();
        s.message.clear();
    });
    emit_status(app);
    let result = sync_once(&state).await;
    match &result {
        Ok(changed) => {
            *shared.last_error.lock().unwrap_or_else(|e| e.into_inner()) = None;
            shared.needs_reauth.store(false, Ordering::SeqCst);
            shared.set_status(|s| {
                s.state = "idle".into();
                s.message.clear();
                s.last_sync_at = db::now_ms();
            });
            if *changed {
                let _ = app.emit("data-changed", ());
            }
        }
        Err(e) => {
            *shared.last_error.lock().unwrap_or_else(|e| e.into_inner()) = Some(Instant::now());
            let msg = e.to_string();
            let offline = matches!(e, AppError::Http(h) if h.is_connect() || h.is_timeout() || h.is_request());
            let auth = msg.strip_prefix("CLOUD_AUTH: ").or_else(|| msg.strip_prefix("CLOUD_MISSING: ")).or_else(|| msg.strip_prefix("CLOUD_SETUP: "));
            if let Some(rest) = auth {
                shared.needs_reauth.store(true, Ordering::SeqCst);
                shared.forget_releases();
                shared.set_status(|s| {
                    s.state = "reauth".into();
                    s.message = rest.to_string();
                });
            } else if offline {
                shared.set_status(|s| {
                    s.state = "offline".into();
                    s.message = "No internet connection. Your work is saved on this computer and will be sent automatically.".into();
                });
            } else {
                shared.forget_releases();
                shared.set_status(|s| {
                    s.state = "error".into();
                    s.message = msg;
                });
            }
        }
    }
    emit_status(app);
    result.map(|_| ())
}

/// One round without the window (used by run_sync and by the tests). Returns true when
/// other computers' changes arrived.
pub async fn sync_once(state: &AppState) -> AppResult<bool> {
    let gh = client(state)?;
    let changed = sync_data(state, &gh).await?;
    // Screenshots are separate files; a failure here must not stop the records from syncing.
    let _ = upload_proofs(state, &gh).await;
    Ok(changed)
}

async fn sync_data(state: &AppState, gh: &GitHub) -> AppResult<bool> {
    let mut changed = false;
    let space = state.sync.space.clone();
    let remote = read_remote(state, gh).await?;
    let (mut local_gen, force_push, has_data) = {
        let conn = state.conn();
        (
            meta_get(&conn, "generation")?.and_then(|g| g.parse::<i64>().ok()).unwrap_or(1),
            meta_get(&conn, "force_push")?.is_some(),
            crate::auth::user_count(&conn)? > 0,
        )
    };
    let Some((remote, sha)) = remote else {
        if has_data {
            push_full(state, gh, None, local_gen, PackCleanup::All).await?;
            let _ = daily_copy(state, gh).await;
        }
        return Ok(changed);
    };
    let records = release_id(state, gh, &space.records_tag, "School records").await?;
    let remote_gen = remote.generation.max(1);

    if force_push || remote_gen < local_gen {
        // A backup was restored here: this computer's data becomes the truth.
        let g = local_gen.max(remote_gen + 1);
        push_full(state, gh, Some((&remote, &sha)), g, PackCleanup::All).await?;
        return Ok(changed);
    }
    if remote_gen > local_gen {
        // A backup was restored on another computer: take the online data as it is.
        let tmp = download_copy(state, gh, remote.copy_asset_id).await?;
        {
            let conn = state.conn();
            replace_local(&conn, &tmp)?;
            meta_set(&conn, "generation", &remote_gen.to_string())?;
            meta_set(&conn, "last_remote_id", &remote.copy_asset_id.to_string())?;
            meta_set(&conn, "pushed_seq", &change_seq(&conn)?.to_string())?;
        }
        let _ = std::fs::remove_file(&tmp);
        end_session_if_user_gone(state);
        local_gen = remote_gen;
        changed = true;
    }

    // 1. The full copy changed (another computer tidied up): merge it. Rows this computer has
    //    that the copy lacks are queued to be sent again, so nothing can be lost.
    let last_id = meta_get(&state.conn(), "last_remote_id")?.unwrap_or_default();
    if remote.copy_asset_id.to_string() != last_id {
        let tmp = download_copy(state, gh, remote.copy_asset_id).await?;
        let merged = {
            let conn = state.conn();
            let (_, merged) = merge_into_local(&conn, &tmp)?;
            meta_set(&conn, "last_remote_id", &remote.copy_asset_id.to_string())?;
            if crate::auth::user_count(&conn)? > 0 {
                db::device_code(&conn)?;
            }
            merged
        };
        let _ = std::fs::remove_file(&tmp);
        if merged > 0 {
            changed = true;
            end_session_if_user_gone(state);
        }
    }

    // 2. Changes sent by other computers since then.
    let assets = gh.list_assets(records).await?;
    let prefix = format!("pack-g{local_gen}-");
    let packs: Vec<&Asset> = assets.iter().filter(|a| a.name.starts_with(&prefix)).collect();
    let applied: std::collections::HashSet<String> = {
        let conn = state.conn();
        let mut stmt = conn.prepare("SELECT id FROM applied_packs")?;
        let set = stmt.query_map([], |r| r.get::<_, String>(0))?.collect::<Result<_, _>>()?;
        set
    };
    for p in packs.iter().filter(|p| !applied.contains(&p.id.to_string())) {
        let bytes = gh.download_asset(p.id).await?;
        let n = {
            let conn = state.conn();
            let n = apply_pack(&conn, &bytes)?;
            conn.execute("INSERT OR REPLACE INTO applied_packs (id, at) VALUES (?1, ?2)", rusqlite::params![p.id.to_string(), db::now_ms()])?;
            n
        };
        if n > 0 {
            changed = true;
        }
    }
    if changed {
        end_session_if_user_gone(state);
    }
    {
        // Forget change files that no longer exist online (they were tidied into the full copy).
        let conn = state.conn();
        let ids: Vec<String> = packs.iter().map(|p| p.id.to_string()).collect();
        let mut stmt = conn.prepare("SELECT id FROM applied_packs")?;
        let known: Vec<String> = stmt.query_map([], |r| r.get(0))?.collect::<Result<_, _>>()?;
        for id in known.iter().filter(|id| !ids.contains(id)) {
            conn.execute("DELETE FROM applied_packs WHERE id = ?1", [id])?;
        }
    }

    // The day-old tier: the first computer to sync each day keeps a copy of the records as they
    // are now (everything from all computers so far), before today's new work is sent.
    if has_data {
        let _ = daily_copy(state, gh).await;
    }

    // 3. Send this computer's changes.
    let (pending, seq, pushed) = {
        let conn = state.conn();
        (db::pending_rows(&conn)?, change_seq(&conn)?, meta_get(&conn, "pushed_seq")?.and_then(|v| v.parse::<i64>().ok()).unwrap_or(-1))
    };
    let older_changes = pending == 0 && seq != pushed; // changes made before change files existed
    let copy_age_hours = chrono::DateTime::parse_from_rfc3339(&remote.saved_at)
        .map(|t| (chrono::Utc::now() - t.with_timezone(&chrono::Utc)).num_minutes() as f64 / 60.0)
        .unwrap_or(0.0);
    let tidy_up = packs.len() >= COMPACT_AFTER_PACKS || (copy_age_hours >= COMPACT_AFTER_HOURS && pending > 0);
    if older_changes || pending > MAX_PACK_ROWS || tidy_up {
        // Make sure nobody replaced the full copy while we were working; if so, merge it next round.
        if gh.file_sha(&space.state_path).await?.as_deref() != Some(sha.as_str()) {
            state.sync.notify_now();
            return Ok(changed);
        }
        let ids = packs.iter().map(|p| p.id).collect();
        push_full(state, gh, Some((&remote, &sha)), local_gen, PackCleanup::These(ids)).await?;
    } else if pending > 0 {
        push_pack(state, gh, records, local_gen).await?;
    }
    Ok(changed)
}

/// More changed rows than this are sent as a full copy instead of a change file.
const MAX_PACK_ROWS: i64 = 4000;
/// Tidy up (send a full copy and remove change files) after this many change files...
const COMPACT_AFTER_PACKS: usize = 40;
/// ...or when the full copy is this old and there is something new.
const COMPACT_AFTER_HOURS: f64 = 6.0;

enum PackCleanup {
    /// Remove every change file (after a restore or the first upload).
    All,
    /// Remove these change files; they are inside the full copy just sent.
    These(Vec<u64>),
}

fn stamp() -> String {
    chrono::Utc::now().format("%Y%m%d-%H%M%S%3f").to_string()
}

fn short_device(state: &AppState) -> AppResult<String> {
    let d = db::device_id(&state.conn())?;
    Ok(d.chars().filter(|c| c.is_ascii_alphanumeric()).take(8).collect())
}

/// Send the rows changed on this computer as one small change file.
async fn push_pack(state: &AppState, gh: &GitHub, records: u64, generation: i64) -> AppResult<()> {
    let (bytes, seq, rows) = {
        let conn = state.conn();
        let seq = change_seq(&conn)?;
        let (bytes, rows) = build_pack(&conn, seq)?;
        (bytes, seq, rows)
    };
    if rows == 0 {
        return Ok(());
    }
    let name = format!("pack-g{generation}-{}-{}-{seq}.json.gz", stamp(), short_device(state)?);
    let asset = gh.upload_asset(records, &name, bytes, MIME).await?;
    {
        let conn = state.conn();
        conn.execute("DELETE FROM pending_changes WHERE seq <= ?1", [seq])?;
        conn.execute("INSERT OR REPLACE INTO applied_packs (id, at) VALUES (?1, ?2)", rusqlite::params![asset.id.to_string(), db::now_ms()])?;
        meta_set(&conn, "pushed_seq", &seq.to_string())?;
    }
    *state.sync.dirty_at.lock().unwrap_or_else(|e| e.into_inner()) = None;
    Ok(())
}

/// Send a full copy of the local data and point `school-records.json` at it, then remove the
/// change files it already contains and copies older than the previous one.
async fn push_full(state: &AppState, gh: &GitHub, existing: Option<(&RemoteState, &str)>, generation: i64, cleanup: PackCleanup) -> AppResult<()> {
    let space = state.sync.space.clone();
    let records = release_id(state, gh, &space.records_tag, "School records").await?;
    let (bytes, seq) = snapshot(state)?;
    let device = short_device(state)?;
    let name = format!("copy-g{generation}-{}-{device}.db.gz", stamp());
    let asset = gh.upload_asset(records, &name, bytes, MIME).await?;
    let pointer = RemoteState {
        app: APP_NAME.into(),
        note: "Kept by the app. Please do not edit this file by hand.".into(),
        generation,
        schema: db::schema_version(),
        copy_asset_id: asset.id,
        copy_name: name,
        saved_at: chrono::Utc::now().to_rfc3339(),
        saved_by: device,
    };
    let text = serde_json::to_vec_pretty(&pointer)?;
    match gh.put_file(&space.state_path, &text, existing.map(|e| e.1), "Save the school's records").await? {
        Put::Saved => {}
        Put::Conflict => {
            // Another computer saved first: drop this copy, merge theirs next round, then try again.
            let _ = gh.delete_asset(asset.id).await;
            state.sync.notify_now();
            return Ok(());
        }
    }
    {
        let conn = state.conn();
        meta_set(&conn, "last_remote_id", &asset.id.to_string())?;
        meta_set(&conn, "pushed_seq", &seq.to_string())?;
        meta_set(&conn, "generation", &generation.to_string())?;
        meta_del(&conn, "force_push")?;
        conn.execute("DELETE FROM pending_changes WHERE seq <= ?1", [seq])?;
    }
    *state.sync.dirty_at.lock().unwrap_or_else(|e| e.into_inner()) = None;

    // Tidy up: keep the current and the previous full copy (the "recent" tier).
    let assets = gh.list_assets(records).await.unwrap_or_default();
    let previous = existing.map(|e| e.0.copy_asset_id).unwrap_or(0);
    let keep = [asset.id, previous];
    for c in assets.iter().filter(|a| a.name.starts_with("copy-") && !keep[..KEEP_COPIES].contains(&a.id)) {
        let _ = gh.delete_asset(c.id).await;
    }
    let old: Vec<u64> = match cleanup {
        PackCleanup::All => assets.iter().filter(|a| a.name.starts_with("pack-")).map(|a| a.id).collect(),
        PackCleanup::These(ids) => ids,
    };
    for id in old {
        if gh.delete_asset(id).await.is_ok() {
            let _ = state.conn().execute("DELETE FROM applied_packs WHERE id = ?1", [id.to_string()]);
        }
    }
    Ok(())
}

/// One copy per day in the "daily-copies" release; the newest 30 are kept.
async fn daily_copy(state: &AppState, gh: &GitHub) -> AppResult<()> {
    let today = db::today();
    if meta_get(&state.conn(), "last_cloud_backup")?.as_deref() == Some(today.as_str()) {
        return Ok(());
    }
    let rel = release_id(state, gh, &state.sync.space.daily_tag.clone(), "Daily copies").await?;
    let mut copies: Vec<Asset> = gh.list_assets(rel).await?.into_iter().filter(|a| a.name.starts_with("daily-")).collect();
    let name = format!("daily-{today}.db.gz");
    if !copies.iter().any(|a| a.name == name) {
        let (bytes, _) = snapshot(state)?;
        copies.push(gh.upload_asset(rel, &name, bytes, MIME).await?);
    }
    copies.sort_by(|a, b| a.name.cmp(&b.name));
    while copies.len() > KEEP_DAILY {
        let old = copies.remove(0);
        let _ = gh.delete_asset(old.id).await;
    }
    meta_set(&state.conn(), "last_cloud_backup", &today)?;
    Ok(())
}

/// Send payment screenshots added on this computer (one release per month).
async fn upload_proofs(state: &AppState, gh: &GitHub) -> AppResult<()> {
    let pending = crate::attachments::pending_uploads(&state.conn(), &state.data_dir)?;
    if pending.is_empty() {
        return Ok(());
    }
    let month = chrono::Local::now().format("%Y-%m").to_string();
    let tag = format!("{}{month}", state.sync.space.proofs_prefix);
    let rel = release_id(state, gh, &tag, &format!("Payment screenshots {month}")).await?;
    for (id, mime, _name, path) in pending {
        let bytes = std::fs::read(&path)?;
        let ext = path.extension().map(|e| e.to_string_lossy().to_string()).unwrap_or_else(|| "bin".into());
        let asset = gh.upload_asset(rel, &format!("{id}.{ext}"), bytes, &mime).await?;
        state.conn().execute(
            "UPDATE attachments SET drive_file_id = ?1, updated_at = MAX(?2, updated_at + 1) WHERE id = ?3",
            rusqlite::params![asset.id.to_string(), db::now_ms(), id],
        )?;
    }
    state.sync.notify_change();
    Ok(())
}

/// Download a file kept online (a screenshot added on another computer).
pub async fn download_cloud_file(state: &AppState, id: &str) -> AppResult<Vec<u8>> {
    let Ok(n) = id.parse::<u64>() else { bail!("This screenshot was saved by an older version and cannot be fetched.") };
    client(state)?.download_asset(n).await
}

async fn download_copy(state: &AppState, gh: &GitHub, asset_id: u64) -> AppResult<PathBuf> {
    let bytes = gh.download_asset(asset_id).await?;
    let path = tmp_dir(state)?.join(format!("remote-{}.db", db::new_id()));
    write_db_file(&bytes, &path)?;
    Ok(path)
}

fn sql_value(v: rusqlite::types::ValueRef) -> serde_json::Value {
    use rusqlite::types::ValueRef;
    match v {
        ValueRef::Null => serde_json::Value::Null,
        ValueRef::Integer(i) => serde_json::json!(i),
        ValueRef::Real(f) => serde_json::json!(f),
        ValueRef::Text(t) => serde_json::Value::String(String::from_utf8_lossy(t).into_owned()),
        ValueRef::Blob(b) => serde_json::Value::String(base64::Engine::encode(&base64::engine::general_purpose::STANDARD, b)),
    }
}

fn json_value(v: &serde_json::Value) -> rusqlite::types::Value {
    use rusqlite::types::Value;
    match v {
        serde_json::Value::Null => Value::Null,
        serde_json::Value::Bool(b) => Value::Integer(*b as i64),
        serde_json::Value::Number(n) => match n.as_i64() {
            Some(i) => Value::Integer(i),
            None => Value::Real(n.as_f64().unwrap_or(0.0)),
        },
        serde_json::Value::String(s) => Value::Text(s.clone()),
        other => Value::Text(other.to_string()),
    }
}

/// The full rows behind `pending_changes` (up to `upto_seq`), gzipped JSON. Returns (bytes, rows).
pub fn build_pack(conn: &Connection, upto_seq: i64) -> AppResult<(Vec<u8>, i64)> {
    let mut by_table: std::collections::BTreeMap<String, Vec<String>> = Default::default();
    {
        let mut stmt = conn.prepare("SELECT tbl, row_id FROM pending_changes WHERE seq <= ?1")?;
        for r in stmt.query_map([upto_seq], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))? {
            let (t, id) = r?;
            by_table.entry(t).or_default().push(id);
        }
    }
    let mut tables = serde_json::Map::new();
    let mut count = 0i64;
    for (t, ids) in by_table {
        if !SYNC_TABLES.contains(&t.as_str()) {
            continue;
        }
        let cols = table_columns(conn, &t)?;
        let sql = format!("SELECT {} FROM {t} WHERE id = ?1", cols.join(", "));
        let mut stmt = conn.prepare_cached(&sql)?;
        let mut rows = Vec::new();
        for id in ids {
            let row = stmt
                .query_row([&id], |r| {
                    let mut m = serde_json::Map::new();
                    for (i, c) in cols.iter().enumerate() {
                        m.insert(c.clone(), sql_value(r.get_ref(i)?));
                    }
                    Ok(serde_json::Value::Object(m))
                })
                .optional()?;
            if let Some(row) = row {
                rows.push(row);
                count += 1;
            }
        }
        tables.insert(t, serde_json::Value::Array(rows));
    }
    let doc = serde_json::json!({ "v": 1, "schema": db::schema_version(), "tables": tables });
    let mut enc = GzEncoder::new(Vec::new(), flate2::Compression::default());
    enc.write_all(serde_json::to_string(&doc)?.as_bytes())?;
    Ok((enc.finish()?, count))
}

/// Merge a change file from another computer (newest `updated_at` wins). Returns rows changed.
pub fn apply_pack(conn: &Connection, bytes: &[u8]) -> AppResult<usize> {
    let mut text = String::new();
    GzDecoder::new(bytes).read_to_string(&mut text)?;
    let doc: serde_json::Value = serde_json::from_str(&text)?;
    if doc["schema"].as_i64().unwrap_or(0) > db::schema_version() {
        bail!("Another computer uses a newer version of The Smart School Fees. Please install the latest version here too.");
    }
    conn.execute_batch("BEGIN IMMEDIATE; UPDATE sync_counter SET merging = 1 WHERE id = 1;")?;
    let res = (|| {
        let mut changed = 0usize;
        let Some(tables) = doc["tables"].as_object() else { return Ok(0) };
        for t in SYNC_TABLES {
            let Some(rows) = tables.get(*t).and_then(|v| v.as_array()) else { continue };
            let local_cols = table_columns(conn, t)?;
            for row in rows {
                let Some(obj) = row.as_object() else { continue };
                let cols: Vec<&String> = local_cols.iter().filter(|c| obj.contains_key(c.as_str())).collect();
                if !cols.iter().any(|c| *c == "id") || !cols.iter().any(|c| *c == "updated_at") {
                    continue;
                }
                let list = cols.iter().map(|c| c.as_str()).collect::<Vec<_>>().join(", ");
                let marks = (1..=cols.len()).map(|i| format!("?{i}")).collect::<Vec<_>>().join(", ");
                let set = cols.iter().filter(|c| **c != "id").map(|c| format!("{c} = excluded.{c}")).collect::<Vec<_>>().join(", ");
                let sql = format!(
                    "INSERT INTO {t} ({list}) VALUES ({marks}) ON CONFLICT(id) DO UPDATE SET {set} WHERE excluded.updated_at > {t}.updated_at"
                );
                let mut stmt = conn.prepare_cached(&sql)?;
                let values: Vec<rusqlite::types::Value> = cols.iter().map(|c| json_value(&obj[c.as_str()])).collect();
                changed += stmt.execute(rusqlite::params_from_iter(values.iter()))?;
            }
        }
        Ok::<usize, AppError>(changed)
    })();
    match res {
        Ok(n) => {
            conn.execute_batch("UPDATE sync_counter SET merging = 0 WHERE id = 1; COMMIT;")?;
            Ok(n)
        }
        Err(e) => {
            let _ = conn.execute_batch("ROLLBACK;");
            let _ = conn.execute_batch("UPDATE sync_counter SET merging = 0 WHERE id = 1;");
            Err(e)
        }
    }
}

fn tmp_dir(state: &AppState) -> AppResult<PathBuf> {
    let dir = state.data_dir.join("sync-tmp");
    std::fs::create_dir_all(&dir)?;
    Ok(dir)
}

/// Consistent copy of the local database (without this computer's private sync settings), gzipped.
fn snapshot(state: &AppState) -> AppResult<(Vec<u8>, i64)> {
    let path = tmp_dir(state)?.join(format!("upload-{}.db", db::new_id()));
    let seq = {
        let conn = state.conn();
        let seq = change_seq(&conn)?;
        conn.execute("VACUUM INTO ?1", [path.to_string_lossy().to_string()])?;
        seq
    };
    {
        let c = Connection::open(&path)?;
        // Computer-private tables are emptied and the file compacted, so the upload stays small.
        c.execute_batch("PRAGMA journal_mode = DELETE; DELETE FROM sync_meta; DELETE FROM pending_changes; DELETE FROM applied_packs; VACUUM;")?;
    }
    let raw = std::fs::read(&path)?;
    let _ = std::fs::remove_file(&path);
    let mut enc = GzEncoder::new(Vec::new(), flate2::Compression::default());
    enc.write_all(&raw)?;
    Ok((enc.finish()?, seq))
}

/// Write downloaded bytes (gzip or plain SQLite) to `path` and bring it to the current schema.
pub fn write_db_file(bytes: &[u8], path: &Path) -> AppResult<()> {
    let raw = if bytes.starts_with(&[0x1f, 0x8b]) {
        let mut out = Vec::new();
        GzDecoder::new(bytes).read_to_end(&mut out)?;
        out
    } else {
        bytes.to_vec()
    };
    if !raw.starts_with(b"SQLite format 3\0") {
        bail!("This file is not a backup from The Smart School Fees.");
    }
    std::fs::write(path, raw)?;
    let c = Connection::open(path)?;
    let ok: i64 = c.query_row("SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'students'", [], |r| r.get(0))?;
    if ok == 0 {
        bail!("This file is not a backup from The Smart School Fees.");
    }
    db::migrate(&c)?;
    Ok(())
}

fn table_columns(conn: &Connection, table: &str) -> AppResult<Vec<String>> {
    let mut stmt = conn.prepare(&format!("PRAGMA main.table_info({table})"))?;
    let cols = stmt.query_map([], |r| r.get::<_, String>(1))?.collect::<Result<Vec<_>, _>>()?;
    Ok(cols)
}

fn with_attached<T>(conn: &Connection, path: &Path, f: impl FnOnce(&Connection) -> AppResult<T>) -> AppResult<T> {
    conn.execute("ATTACH DATABASE ?1 AS r", [path.to_string_lossy().to_string()])?;
    let res = (|| {
        conn.execute_batch("BEGIN IMMEDIATE; UPDATE sync_counter SET merging = 1 WHERE id = 1;")?;
        let out = f(conn)?;
        conn.execute_batch("UPDATE sync_counter SET merging = 0 WHERE id = 1; COMMIT;")?;
        Ok(out)
    })();
    if res.is_err() {
        let _ = conn.execute_batch("ROLLBACK;");
        let _ = conn.execute_batch("UPDATE sync_counter SET merging = 0 WHERE id = 1;");
    }
    let _ = conn.execute("DETACH DATABASE r", []);
    res
}

/// Row-level merge of another copy of the data into the local database.
/// Returns (local had rows the other copy lacked or had older, number of local rows changed).
pub fn merge_into_local(conn: &Connection, path: &Path) -> AppResult<(bool, usize)> {
    with_attached(conn, path, |conn| {
        let mut ahead = false;
        let mut changed = 0usize;
        for t in SYNC_TABLES {
            let cols = table_columns(conn, t)?;
            // Rows this computer has that the other copy lacks (or has older) are queued to be sent.
            let queued = conn.execute(
                &format!(
                    "INSERT OR REPLACE INTO main.pending_changes (tbl, row_id, seq)
                     SELECT '{t}', m.id, (SELECT seq FROM main.sync_counter WHERE id = 1)
                     FROM main.{t} m LEFT JOIN r.{t} x ON x.id = m.id WHERE x.id IS NULL OR m.updated_at > x.updated_at"
                ),
                [],
            )?;
            ahead |= queued > 0;
            let list = cols.join(", ");
            let set = cols.iter().filter(|c| *c != "id").map(|c| format!("{c} = excluded.{c}")).collect::<Vec<_>>().join(", ");
            changed += conn.execute(
                &format!(
                    "INSERT INTO main.{t} ({list}) SELECT {list} FROM r.{t} WHERE true
                     ON CONFLICT(id) DO UPDATE SET {set} WHERE excluded.updated_at > {t}.updated_at"
                ),
                [],
            )?;
        }
        Ok((ahead, changed))
    })
}

/// Replace all local school data with another copy (restore / "use the online records").
pub fn replace_local(conn: &Connection, path: &Path) -> AppResult<()> {
    conn.execute_batch("DELETE FROM pending_changes; DELETE FROM applied_packs;")?;
    with_attached(conn, path, |conn| {
        for t in SYNC_TABLES {
            let list = table_columns(conn, t)?.join(", ");
            conn.execute(&format!("DELETE FROM main.{t}"), [])?;
            conn.execute(&format!("INSERT INTO main.{t} ({list}) SELECT {list} FROM r.{t}"), [])?;
        }
        Ok(())
    })
}

/// Safety copy of local data before it is replaced.
pub fn local_safety_copy(state: &AppState, label: &str) -> AppResult<PathBuf> {
    let dir = state.data_dir.join("backups");
    std::fs::create_dir_all(&dir)?;
    let path = dir.join(format!("{label}-{}.db", chrono::Local::now().format("%Y%m%d-%H%M%S")));
    state.conn().execute("VACUUM INTO ?1", [path.to_string_lossy().to_string()])?;
    Ok(path)
}

fn end_session_if_user_gone(state: &AppState) {
    let Ok(u) = state.user() else { return };
    let ok: i64 = state
        .conn()
        .query_row("SELECT COUNT(*) FROM users WHERE id = ?1 AND deleted = 0 AND active = 1", [&u.id], |r| r.get(0))
        .unwrap_or(1);
    if ok == 0 {
        state.set_session(None);
    }
}

// ---------------- commands ----------------

#[tauri::command]
pub async fn cloud_status_cmd(state: State<'_, AppState>) -> AppResult<CloudStatus> {
    cloud_status(&state)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectResult {
    pub repo: String,
    pub remote_found: bool,
    pub needs_choice: bool,
    pub adopted: bool,
}

/// Check a link before it is used: the repository exists, the token can save to it, and it is private.
async fn check_link(l: &CloudLink) -> AppResult<String> {
    let info = GitHub::new(l)?.repo_info().await.map_err(|e| {
        let m = e.to_string();
        match m.split_once(": ") {
            Some(("CLOUD_AUTH", rest)) if rest.starts_with("GitHub refused the access token") => {
                AppError::msg("GitHub refused this access token. Please check that it was copied completely and that it has not been deleted.")
            }
            Some(("CLOUD_AUTH" | "CLOUD_MISSING", rest)) => AppError::msg(rest.to_string()),
            _ => e,
        }
    })?;
    if !info.can_write {
        bail!("This access token can read {} but cannot save to it. It needs \"Contents: Read and write\".", info.full_name);
    }
    if !info.private {
        bail!("{} is a public repository. The school's records must be kept in a private repository.", info.full_name);
    }
    Ok(info.full_name)
}

/// Link this computer to the repository the active token opens (and bring in its records if
/// this computer is new).
pub async fn connect_inner(state: &AppState) -> AppResult<ConnectResult> {
    let initialized = crate::auth::user_count(&state.conn())? > 0;
    let Some((l, _)) = link(state) else {
        bail!("Please enter the school's repository and access token first.");
    };
    let repo = check_link(&l).await?;
    let gh = GitHub::new(&l)?;
    {
        let conn = state.conn();
        let previous = meta_get(&conn, "cloud_repo")?.unwrap_or_default();
        if !previous.eq_ignore_ascii_case(&repo) {
            // A different repository: forget everything known about the old one.
            for k in ["last_remote_id", "last_cloud_backup", "pushed_seq", "awaiting_choice"] {
                meta_del(&conn, k)?;
            }
        }
        meta_set(&conn, "cloud_repo", &repo)?;
    }
    state.sync.forget_releases();
    state.sync.connected.store(true, Ordering::SeqCst);
    state.sync.needs_reauth.store(false, Ordering::SeqCst);

    let remote = read_remote(state, &gh).await?;
    let mut result = ConnectResult { repo, remote_found: remote.is_some(), needs_choice: false, adopted: false };
    match remote {
        Some((r, _)) if !initialized => {
            adopt_remote(state, &gh, &r).await?;
            result.adopted = true;
        }
        Some(_) => {
            if meta_get(&state.conn(), "last_remote_id")?.unwrap_or_default().is_empty() {
                meta_set(&state.conn(), "awaiting_choice", "1")?;
                result.needs_choice = true;
            } else {
                state.sync.notify_now();
            }
        }
        None => state.sync.notify_now(),
    }
    Ok(result)
}

#[tauri::command]
pub async fn cloud_connect(app: AppHandle, state: State<'_, AppState>) -> AppResult<ConnectResult> {
    if crate::auth::user_count(&state.conn())? > 0 {
        state.require(ADMIN)?;
    }
    let result = connect_inner(&state).await?;
    if result.adopted {
        let _ = app.emit("data-changed", ());
    }
    if let Ok(u) = state.user() {
        db::log(&state.conn(), &u, "Connected the online copy", &result.repo)?;
    }
    emit_status(&app);
    Ok(result)
}

/// Save a repository and access token on this computer (Settings, or the first start when the
/// app has no built-in token). It is checked first, kept in Windows Credential Manager, and used
/// from then on, also after a restart, until it is changed again or the app is uninstalled.
pub async fn save_link_inner(state: &AppState, repo: &str, token: &str) -> AppResult<ConnectResult> {
    let Some(repo) = github::normalize_repo(repo) else {
        bail!("Please enter the repository as owner/name, for example school-account/school-records.");
    };
    let token = token.trim();
    if token.len() < 20 || token.contains(char::is_whitespace) {
        bail!("Please paste the whole access token.");
    }
    let l = CloudLink { repo, token: token.to_string() };
    check_link(&l).await?;
    if state.sync.link_override.lock().unwrap_or_else(|e| e.into_inner()).is_some() {
        *state.sync.link_override.lock().unwrap_or_else(|e| e.into_inner()) = Some(l.clone());
    } else {
        github::save_in(github::LINK_USER, &l)?;
    }
    connect_inner(state).await
}

#[tauri::command]
pub async fn cloud_save_link(app: AppHandle, state: State<'_, AppState>, repo: String, token: String) -> AppResult<ConnectResult> {
    let me = if crate::auth::user_count(&state.conn())? > 0 { Some(state.require(ADMIN)?) } else { None };
    let result = save_link_inner(&state, &repo, &token).await?;
    if let Some(me) = me {
        db::log(&state.conn(), &me, "Changed the access token for the online copy", &result.repo)?;
    }
    if result.adopted {
        let _ = app.emit("data-changed", ());
    }
    emit_status(&app);
    Ok(result)
}

/// Stop using the token saved on this computer and go back to the one built into the app.
#[tauri::command]
pub async fn cloud_use_built_in(app: AppHandle, state: State<'_, AppState>) -> AppResult<ConnectResult> {
    let me = state.require(ADMIN)?;
    if github::built_in().is_none() {
        bail!("This copy of the app has no built-in access token.");
    }
    github::forget_in(github::LINK_USER);
    let result = connect_inner(&state).await?;
    db::log(&state.conn(), &me, "Went back to the built-in access token", &result.repo)?;
    emit_status(&app);
    Ok(result)
}

async fn adopt_remote(state: &AppState, gh: &GitHub, r: &RemoteState) -> AppResult<()> {
    let tmp = download_copy(state, gh, r.copy_asset_id).await?;
    {
        let conn = state.conn();
        replace_local(&conn, &tmp)?;
        meta_set(&conn, "generation", &r.generation.max(1).to_string())?;
        meta_set(&conn, "last_remote_id", &r.copy_asset_id.to_string())?;
        meta_set(&conn, "pushed_seq", &change_seq(&conn)?.to_string())?;
        meta_del(&conn, "awaiting_choice")?;
    }
    let _ = std::fs::remove_file(&tmp);
    end_session_if_user_gone(state);
    Ok(())
}

/// After linking a computer that already had data to a repository that also has data:
/// "cloud" = replace this computer's data with the online records; "merge" = combine both.
#[tauri::command]
pub async fn cloud_resolve(app: AppHandle, state: State<'_, AppState>, mode: String) -> AppResult<bool> {
    if crate::auth::user_count(&state.conn())? > 0 && state.user().is_ok() {
        state.require(ADMIN)?;
    }
    match mode.as_str() {
        "cloud" => {
            local_safety_copy(&state, "before-using-online-records")?;
            let gh = client(&state)?;
            let Some((r, _)) = read_remote(&state, &gh).await? else {
                bail!("No school records were found online.");
            };
            adopt_remote(&state, &gh, &r).await?;
            let _ = app.emit("data-changed", ());
        }
        "merge" => {
            meta_del(&state.conn(), "awaiting_choice")?;
            state.sync.notify_now();
        }
        _ => bail!("Unknown option."),
    }
    emit_status(&app);
    Ok(state.user().is_ok())
}

/// Stop saving online on this computer (the token stays; Connect starts again).
#[tauri::command]
pub async fn cloud_disconnect(app: AppHandle, state: State<'_, AppState>) -> AppResult<()> {
    let me = state.require(ADMIN)?;
    state.sync.connected.store(false, Ordering::SeqCst);
    state.sync.needs_reauth.store(false, Ordering::SeqCst);
    {
        let conn = state.conn();
        let repo = meta_get(&conn, "cloud_repo")?.unwrap_or_default();
        for k in ["cloud_repo", "last_remote_id", "last_cloud_backup", "awaiting_choice", "pushed_seq"] {
            meta_del(&conn, k)?;
        }
        db::log(&conn, &me, "Stopped saving online on this computer", &repo)?;
    }
    state.sync.set_status(|s| {
        s.state = "off".into();
        s.message.clear();
    });
    emit_status(&app);
    Ok(())
}

#[tauri::command]
pub async fn sync_now(app: AppHandle, state: State<'_, AppState>) -> AppResult<CloudStatus> {
    if !state.sync.connected.load(Ordering::SeqCst) {
        bail!("This computer is not saving online yet.");
    }
    if meta_get(&state.conn(), "awaiting_choice")?.is_some() {
        bail!("Choose how to combine this computer's data with the online records first.");
    }
    let _ = run_sync(&app).await;
    cloud_status(&state)
}

/// "Forgot password": whoever has the school's access token may reset a password.
#[tauri::command]
pub async fn cloud_verify_owner(state: State<'_, AppState>, token: String) -> AppResult<()> {
    let Some((l, _)) = link(&state) else {
        bail!("This computer has no access token for the online records, so passwords cannot be reset this way.");
    };
    let entered = token.trim();
    let ok = entered == l.token.trim() || check_link(&CloudLink { repo: l.repo.clone(), token: entered.to_string() }).await.is_ok();
    if entered.is_empty() || !ok {
        bail!("That access token does not open the school's records.");
    }
    crate::auth::mark_reset_allowed(&state);
    Ok(())
}

/// Crash recovery: rebuild this computer's data from the online records.
pub async fn recover_from_cloud(state: &AppState) -> AppResult<()> {
    let gh = client(state)?;
    let Some((r, _)) = read_remote(state, &gh).await? else {
        bail!("No school records were found online.");
    };
    let tmp = download_copy(state, &gh, r.copy_asset_id).await?;
    {
        let conn = state.conn();
        replace_local(&conn, &tmp)?;
        meta_set(&conn, "cloud_repo", &gh.repo())?;
        meta_set(&conn, "generation", &r.generation.max(1).to_string())?;
        meta_set(&conn, "last_remote_id", &r.copy_asset_id.to_string())?;
        meta_set(&conn, "pushed_seq", &change_seq(&conn)?.to_string())?;
        db::log_activity(&conn, "", "", "System", "Recovered data from the online records", &gh.repo())?;
    }
    let _ = std::fs::remove_file(&tmp);
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudSetupFile {
    pub path: String,
    pub name: String,
    pub size: u64,
}

/// Look for SmartSchoolFees-Setup.xlsx anywhere in the school's repository.
pub async fn find_setup_inner(state: &AppState) -> AppResult<Option<CloudSetupFile>> {
    let gh = client(state)?;
    Ok(gh.find_file(&state.sync.space.setup_file).await?.map(|(path, size)| CloudSetupFile {
        name: path.rsplit('/').next().unwrap_or(&path).to_string(),
        path,
        size,
    }))
}

#[tauri::command]
pub async fn cloud_find_setup_file(state: State<'_, AppState>) -> AppResult<Option<CloudSetupFile>> {
    find_setup_inner(&state).await
}

/// Download the setup file to this computer and return where it was saved.
pub async fn fetch_setup_inner(state: &AppState, path: &str) -> AppResult<String> {
    let bytes = client(state)?.download_path(path).await?;
    if !bytes.starts_with(b"PK") {
        bail!("The setup file in the repository is not an Excel workbook (.xlsx).");
    }
    let target = tmp_dir(state)?.join(crate::setup_file::SETUP_FILE_NAME);
    std::fs::write(&target, bytes)?;
    Ok(target.to_string_lossy().to_string())
}

#[tauri::command]
pub async fn cloud_fetch_setup_file(state: State<'_, AppState>, path: String) -> AppResult<String> {
    fetch_setup_inner(&state, &path).await
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct CloudBackup {
    pub id: String,
    pub name: String,
    /// recent | daily
    pub kind: String,
    pub created_at: String,
    pub size: u64,
}

/// Online copies, newest first: the recent full copies, then one per day.
pub async fn list_backups_inner(state: &AppState) -> AppResult<Vec<CloudBackup>> {
    let gh = client(state)?;
    let space = state.sync.space.clone();
    let mut out = Vec::new();
    for (tag, prefix, kind) in [(&space.records_tag, "copy-", "recent"), (&space.daily_tag, "daily-", "daily")] {
        let Some(rel) = gh.find_release(tag).await? else { continue };
        let mut list: Vec<CloudBackup> = gh
            .list_assets(rel)
            .await?
            .into_iter()
            .filter(|a| a.name.starts_with(prefix))
            .map(|a| CloudBackup { id: a.id.to_string(), name: a.name, kind: kind.into(), created_at: a.created_at, size: a.size })
            .collect();
        list.reverse();
        out.extend(list);
    }
    Ok(out)
}

#[tauri::command]
pub async fn list_cloud_backups(state: State<'_, AppState>) -> AppResult<Vec<CloudBackup>> {
    state.require(ADMIN)?;
    list_backups_inner(&state).await
}

#[tauri::command]
pub async fn restore_cloud_backup(app: AppHandle, state: State<'_, AppState>, id: String) -> AppResult<()> {
    let me = state.require(ADMIN)?;
    let Ok(n) = id.parse::<u64>() else { bail!("Unknown copy.") };
    let bytes = client(&state)?.download_asset(n).await?;
    let path = tmp_dir(&state)?.join(format!("restore-{}.db", db::new_id()));
    write_db_file(&bytes, &path)?;
    let res = crate::backup::restore_from_path(&state, &path, &me, "Online copy");
    let _ = std::fs::remove_file(&path);
    res?;
    let _ = app.emit("data-changed", ());
    Ok(())
}
