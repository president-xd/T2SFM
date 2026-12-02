use crate::db::{log, log_activity, meta_get, meta_set, new_id, now_ms, soft_delete};
use crate::error::{bail, AppError, AppResult};
use crate::settings;
use crate::state::{role_rank, AppState, SessionUser, ADMIN};
use argon2::password_hash::{PasswordHash, PasswordHasher, PasswordVerifier, SaltString};
use argon2::Argon2;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::time::{Duration, Instant};
use tauri::State;

pub fn hash_password(pw: &str) -> AppResult<String> {
    let salt = SaltString::encode_b64(uuid::Uuid::new_v4().as_bytes()).map_err(|e| AppError::msg(e.to_string()))?;
    Argon2::default()
        .hash_password(pw.as_bytes(), &salt)
        .map(|h| h.to_string())
        .map_err(|e| AppError::msg(format!("Could not secure the password: {e}")))
}

fn verify_password(pw: &str, hash: &str) -> bool {
    PasswordHash::new(hash)
        .map(|h| Argon2::default().verify_password(pw.as_bytes(), &h).is_ok())
        .unwrap_or(false)
}

fn validate_password(pw: &str) -> AppResult<()> {
    if pw.chars().count() < 6 {
        bail!("The password must have at least 6 characters.");
    }
    Ok(())
}

pub fn user_count(conn: &Connection) -> AppResult<i64> {
    Ok(conn.query_row("SELECT COUNT(*) FROM users WHERE deleted = 0", [], |r| r.get(0))?)
}

fn username_taken(conn: &Connection, username: &str, except_id: &str) -> AppResult<bool> {
    let n: i64 = conn.query_row(
        "SELECT COUNT(*) FROM users WHERE deleted = 0 AND lower(username) = lower(?1) AND id <> ?2",
        params![username, except_id],
        |r| r.get(0),
    )?;
    Ok(n > 0)
}

// ---------------- campuses ----------------

#[derive(Serialize, Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Campus {
    pub id: String,
    pub name: String,
    pub code: String,
    pub address: String,
    pub phone: String,
    pub email: String,
    pub bank_details: String,
    pub sort_order: i64,
}

pub fn campuses(conn: &Connection) -> AppResult<Vec<Campus>> {
    let mut stmt = conn.prepare(
        "SELECT id, name, code, address, phone, email, bank_details, sort_order FROM campuses WHERE deleted = 0 ORDER BY sort_order, name COLLATE NOCASE",
    )?;
    let rows = stmt
        .query_map([], |r| {
            Ok(Campus {
                id: r.get(0)?,
                name: r.get(1)?,
                code: r.get(2)?,
                address: r.get(3)?,
                phone: r.get(4)?,
                email: r.get(5)?,
                bank_details: r.get(6)?,
                sort_order: r.get(7)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

pub fn campus(conn: &Connection, id: &str) -> AppResult<Campus> {
    match campuses(conn)?.into_iter().find(|c| c.id == id) {
        Some(c) => Ok(c),
        None => bail!("Campus not found."),
    }
}

fn campus_code(name: &str) -> String {
    let letters: String = name.split_whitespace().next().unwrap_or("").chars().filter(|c| c.is_alphabetic()).take(3).collect();
    if letters.is_empty() {
        "CMP".into()
    } else {
        letters.to_uppercase()
    }
}

fn insert_campus(conn: &Connection, c: &Campus, order: i64) -> AppResult<String> {
    let id = new_id();
    let code = if c.code.trim().is_empty() { campus_code(&c.name) } else { c.code.trim().to_uppercase() };
    let now = now_ms();
    conn.execute(
        "INSERT INTO campuses (id, name, code, address, phone, email, bank_details, sort_order, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?9)",
        params![id, c.name.trim(), code, c.address.trim(), c.phone.trim(), c.email.trim(), c.bank_details.trim(), order, now],
    )?;
    Ok(id)
}

/// Campuses this user may open.
#[tauri::command]
pub async fn list_campuses(state: State<'_, AppState>) -> AppResult<Vec<Campus>> {
    let u = state.user()?;
    let all = campuses(&state.conn())?;
    Ok(if u.all_campuses() { all } else { all.into_iter().filter(|c| c.id == u.home_campus).collect() })
}

#[tauri::command]
pub async fn switch_campus(state: State<'_, AppState>, campus_id: String) -> AppResult<SessionUser> {
    let mut u = state.user()?;
    if !u.all_campuses() && u.home_campus != campus_id {
        return Err(AppError::Forbidden);
    }
    let conn = state.conn();
    campus(&conn, &campus_id)?;
    u.campus_id = campus_id.clone();
    meta_set(&conn, "last_campus", &campus_id)?;
    drop(conn);
    state.set_session(Some(u.clone()));
    Ok(u)
}

#[tauri::command]
pub async fn save_campus(state: State<'_, AppState>, input: Campus) -> AppResult<String> {
    let me = state.require(ADMIN)?;
    if !me.all_campuses() {
        return Err(AppError::Forbidden);
    }
    if input.name.trim().is_empty() {
        bail!("Please enter the campus name.");
    }
    let conn = state.conn();
    let dup: i64 = conn.query_row(
        "SELECT COUNT(*) FROM campuses WHERE deleted = 0 AND lower(name) = lower(?1) AND id <> ?2",
        params![input.name.trim(), input.id],
        |r| r.get(0),
    )?;
    if dup > 0 {
        bail!("A campus with this name already exists.");
    }
    let id = if input.id.is_empty() {
        let order: i64 = conn.query_row("SELECT COALESCE(MAX(sort_order), 0) + 1 FROM campuses", [], |r| r.get(0))?;
        let id = insert_campus(&conn, &input, order)?;
        seed_defaults(&conn, &id)?;
        log(&conn, &me, "Added campus", input.name.trim())?;
        id
    } else {
        let code = if input.code.trim().is_empty() { campus_code(&input.name) } else { input.code.trim().to_uppercase() };
        conn.execute(
            "UPDATE campuses SET name = ?2, code = ?3, address = ?4, phone = ?5, email = ?6, bank_details = ?7, updated_at = MAX(?8, updated_at + 1) WHERE id = ?1",
            params![input.id, input.name.trim(), code, input.address.trim(), input.phone.trim(), input.email.trim(), input.bank_details.trim(), now_ms()],
        )?;
        log(&conn, &me, "Updated campus", input.name.trim())?;
        input.id.clone()
    };
    drop(conn);
    state.sync.notify_change();
    Ok(id)
}

#[tauri::command]
pub async fn delete_campus(state: State<'_, AppState>, id: String) -> AppResult<()> {
    let me = state.require(ADMIN)?;
    if !me.all_campuses() {
        return Err(AppError::Forbidden);
    }
    let conn = state.conn();
    let students: i64 = conn.query_row("SELECT COUNT(*) FROM students WHERE campus_id = ?1 AND deleted = 0", [&id], |r| r.get(0))?;
    if students > 0 {
        bail!("This campus still has {students} student record(s), so it cannot be removed.");
    }
    if campuses(&conn)?.len() <= 1 {
        bail!("At least one campus is needed.");
    }
    if me.campus_id == id {
        bail!("Switch to another campus before removing this one.");
    }
    let c = campus(&conn, &id)?;
    soft_delete(&conn, "campuses", &id)?;
    log(&conn, &me, "Removed campus", &c.name)?;
    drop(conn);
    state.sync.notify_change();
    Ok(())
}

// ---------------- status / first run ----------------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppStatus {
    pub initialized: bool,
    pub school_name: String,
    pub user: Option<SessionUser>,
    pub cloud: crate::sync::CloudStatus,
    pub version: String,
    /// Set when the data on this computer was found damaged at startup.
    pub recovery: Option<String>,
}

#[tauri::command]
pub async fn app_status(state: State<'_, AppState>) -> AppResult<AppStatus> {
    let recovery = state.recovery.lock().unwrap_or_else(|e| e.into_inner()).clone();
    let (initialized, school_name) = {
        let conn = state.conn();
        if recovery.is_some() {
            (true, "The Smart School".to_string())
        } else {
            (user_count(&conn)? > 0, settings::get(&conn, "school_name")?)
        }
    };
    Ok(AppStatus {
        initialized,
        school_name,
        user: state.session.lock().unwrap_or_else(|e| e.into_inner()).clone(),
        cloud: crate::sync::cloud_status(&state)?,
        version: env!("CARGO_PKG_VERSION").to_string(),
        recovery,
    })
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SetupInput {
    pub school_name: String,
    pub campuses: Vec<Campus>,
    pub currency: String,
    pub admin_full_name: String,
    pub admin_username: String,
    pub admin_password: String,
    pub seed_defaults: bool,
}

/// First run: school profile, campuses, first administrator, and (optionally) starter classes and fees.
#[tauri::command]
pub async fn setup_school(state: State<'_, AppState>, input: SetupInput) -> AppResult<SessionUser> {
    if input.school_name.trim().is_empty() {
        bail!("Please enter the school name.");
    }
    let campus_list: Vec<&Campus> = input.campuses.iter().filter(|c| !c.name.trim().is_empty()).collect();
    if campus_list.is_empty() {
        bail!("Please add at least one campus.");
    }
    if input.admin_username.trim().is_empty() {
        bail!("Please choose a username.");
    }
    validate_password(&input.admin_password)?;
    let mut conn = state.conn();
    if user_count(&conn)? > 0 {
        bail!("The school is already set up. Please sign in.");
    }
    let tx = conn.transaction()?;
    settings::put(&tx, "school_name", input.school_name.trim())?;
    settings::put(&tx, "currency", input.currency.trim())?;
    let mut campus_ids = Vec::new();
    for (i, c) in campus_list.iter().enumerate() {
        campus_ids.push(insert_campus(&tx, c, i as i64 + 1)?);
    }

    let now = now_ms();
    let id = new_id();
    let full_name = if input.admin_full_name.trim().is_empty() { "Administrator" } else { input.admin_full_name.trim() };
    tx.execute(
        "INSERT INTO users (id, username, full_name, password_hash, role, active, campus_id, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, 'admin', 1, '', ?5, ?5)",
        params![id, input.admin_username.trim(), full_name, hash_password(&input.admin_password)?, now],
    )?;
    if input.seed_defaults {
        for cid in &campus_ids {
            seed_defaults(&tx, cid)?;
        }
    }
    log_activity(&tx, &campus_ids[0], &id, full_name, "Set up the school", input.school_name.trim())?;
    meta_set(&tx, "last_campus", &campus_ids[0])?;
    tx.commit()?;

    let user = SessionUser {
        id,
        username: input.admin_username.trim().to_string(),
        full_name: full_name.to_string(),
        role: ADMIN.into(),
        home_campus: String::new(),
        campus_id: campus_ids[0].clone(),
    };
    state.set_session(Some(user.clone()));
    drop(conn);
    state.sync.notify_change();
    Ok(user)
}

/// Starter classes and fee heads so a new campus can begin immediately.
pub fn seed_defaults(conn: &Connection, campus_id: &str) -> AppResult<()> {
    let now = now_ms();
    let classes = [
        "Playgroup", "Nursery", "Prep", "Class 1", "Class 2", "Class 3", "Class 4", "Class 5", "Class 6", "Class 7",
        "Class 8", "Class 9", "Class 10",
    ];
    for (i, name) in classes.iter().enumerate() {
        conn.execute(
            "INSERT INTO classes (id, campus_id, name, sections, sort_order, created_at, updated_at) VALUES (?1, ?2, ?3, 'A', ?4, ?5, ?5)",
            params![new_id(), campus_id, name, i as i64 + 1, now],
        )?;
    }
    let heads: [(&str, &str, &str); 5] = [
        ("Tuition Fee", "monthly", ""),
        ("Admission Fee", "once", ""),
        ("Annual Charges", "monthly", "8"),
        ("Examination Fee", "monthly", "12,5"),
        ("Transport Fee", "monthly", ""),
    ];
    for (i, (name, freq, months)) in heads.iter().enumerate() {
        conn.execute(
            "INSERT INTO fee_heads (id, campus_id, name, frequency, months, sort_order, active, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 1, ?7, ?7)",
            params![new_id(), campus_id, name, freq, months, i as i64 + 1, now],
        )?;
    }
    Ok(())
}

// ---------------- sign in / out ----------------

fn starting_campus(conn: &Connection, home: &str) -> AppResult<String> {
    if !home.is_empty() {
        return Ok(home.to_string());
    }
    let list = campuses(conn)?;
    if let Some(last) = meta_get(conn, "last_campus")? {
        if list.iter().any(|c| c.id == last) {
            return Ok(last);
        }
    }
    Ok(list.first().map(|c| c.id.clone()).unwrap_or_default())
}

#[tauri::command]
pub async fn login(state: State<'_, AppState>, username: String, password: String) -> AppResult<SessionUser> {
    if state.recovery.lock().unwrap_or_else(|e| e.into_inner()).is_some() {
        bail!("The data on this computer needs to be recovered first.");
    }
    let conn = state.conn();
    let row: Option<(String, String, String, String, String, i64, String)> = conn
        .query_row(
            "SELECT id, username, full_name, password_hash, role, active, campus_id FROM users WHERE deleted = 0 AND lower(username) = lower(?1)",
            [username.trim()],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?, r.get(6)?)),
        )
        .optional()?;
    let Some((id, uname, full_name, hash, role, active, home)) = row else {
        bail!("The username or password is not correct.");
    };
    if !verify_password(&password, &hash) {
        bail!("The username or password is not correct.");
    }
    if active == 0 {
        bail!("This account is switched off. Please ask the administrator.");
    }
    let campus_id = starting_campus(&conn, &home)?;
    // Register this computer early so its receipt numbers never clash with another computer's.
    crate::db::device_code(&conn)?;
    log_activity(&conn, &campus_id, &id, &full_name, "Signed in", "")?;
    let user = SessionUser { id, username: uname, full_name, role, home_campus: home, campus_id };
    state.set_session(Some(user.clone()));
    drop(conn);
    state.sync.notify_now();
    Ok(user)
}

#[tauri::command]
pub async fn logout(state: State<'_, AppState>) -> AppResult<()> {
    if let Ok(u) = state.user() {
        log(&state.conn(), &u, "Signed out", "")?;
    }
    state.set_session(None);
    state.sync.notify_change();
    Ok(())
}

#[tauri::command]
pub async fn change_password(state: State<'_, AppState>, old_password: String, new_password: String) -> AppResult<()> {
    let user = state.user()?;
    validate_password(&new_password)?;
    let conn = state.conn();
    let hash: String = conn.query_row("SELECT password_hash FROM users WHERE id = ?1", [&user.id], |r| r.get(0))?;
    if !verify_password(&old_password, &hash) {
        bail!("Your current password is not correct.");
    }
    conn.execute(
        "UPDATE users SET password_hash = ?1, updated_at = MAX(?2, updated_at + 1) WHERE id = ?3",
        params![hash_password(&new_password)?, now_ms(), user.id],
    )?;
    log(&conn, &user, "Changed own password", "")?;
    drop(conn);
    state.sync.notify_change();
    Ok(())
}

fn reset_window_open(state: &AppState) -> bool {
    matches!(*state.reset_ok.lock().unwrap_or_else(|e| e.into_inner()), Some(t) if t.elapsed() < Duration::from_secs(600))
}

/// Reset an account's password after the school's access token was entered (see sync::cloud_verify_owner).
#[tauri::command]
pub async fn reset_password_after_check(state: State<'_, AppState>, username: String, new_password: String) -> AppResult<()> {
    if !reset_window_open(&state) {
        bail!("Please enter the school's access token first.");
    }
    validate_password(&new_password)?;
    let conn = state.conn();
    let n = conn.execute(
        "UPDATE users SET password_hash = ?1, active = 1, updated_at = MAX(?2, updated_at + 1) WHERE deleted = 0 AND lower(username) = lower(?3)",
        params![hash_password(&new_password)?, now_ms(), username.trim()],
    )?;
    if n == 0 {
        bail!("There is no user named {}.", username.trim());
    }
    *state.reset_ok.lock().unwrap_or_else(|e| e.into_inner()) = None;
    log_activity(&conn, "", "", "Holder of the access token", "Reset a password", username.trim())?;
    drop(conn);
    state.sync.notify_change();
    Ok(())
}

pub fn mark_reset_allowed(state: &AppState) {
    *state.reset_ok.lock().unwrap_or_else(|e| e.into_inner()) = Some(Instant::now());
}

/// Usernames for the "forgot password" screen (only after the access token was entered).
#[tauri::command]
pub async fn reset_candidates(state: State<'_, AppState>) -> AppResult<Vec<String>> {
    if !reset_window_open(&state) {
        bail!("Please enter the school's access token first.");
    }
    let conn = state.conn();
    let mut stmt = conn.prepare("SELECT username FROM users WHERE deleted = 0 ORDER BY role = 'admin' DESC, username")?;
    let names = stmt.query_map([], |r| r.get(0))?.collect::<Result<Vec<String>, _>>()?;
    Ok(names)
}

// ---------------- user management ----------------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UserRow {
    pub id: String,
    pub username: String,
    pub full_name: String,
    pub role: String,
    pub active: bool,
    pub campus_id: String,
    pub created_at: i64,
}

#[tauri::command]
pub async fn list_users(state: State<'_, AppState>) -> AppResult<Vec<UserRow>> {
    state.require(ADMIN)?;
    list_users_inner(&state.conn())
}

/// Names for filters (any signed-in user).
#[tauri::command]
pub async fn list_user_names(state: State<'_, AppState>) -> AppResult<Vec<UserRow>> {
    state.user()?;
    list_users_inner(&state.conn())
}

fn list_users_inner(conn: &Connection) -> AppResult<Vec<UserRow>> {
    let mut stmt = conn.prepare(
        "SELECT id, username, full_name, role, active, campus_id, created_at FROM users WHERE deleted = 0 ORDER BY full_name COLLATE NOCASE",
    )?;
    let rows = stmt
        .query_map([], |r| {
            Ok(UserRow {
                id: r.get(0)?,
                username: r.get(1)?,
                full_name: r.get(2)?,
                role: r.get(3)?,
                active: r.get::<_, i64>(4)? == 1,
                campus_id: r.get(5)?,
                created_at: r.get(6)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UserInput {
    pub id: Option<String>,
    pub username: String,
    pub full_name: String,
    pub role: String,
    pub active: bool,
    /// Empty = all campuses.
    pub campus_id: String,
    pub password: Option<String>,
}

fn active_admins_except(conn: &Connection, id: &str) -> AppResult<i64> {
    Ok(conn.query_row(
        "SELECT COUNT(*) FROM users WHERE deleted = 0 AND active = 1 AND role = 'admin' AND campus_id = '' AND id <> ?1",
        [id],
        |r| r.get(0),
    )?)
}

#[tauri::command]
pub async fn save_user(state: State<'_, AppState>, input: UserInput) -> AppResult<String> {
    let me = state.require(ADMIN)?;
    if !me.all_campuses() {
        return Err(AppError::Forbidden);
    }
    if role_rank(&input.role) == 0 {
        bail!("Please choose a role.");
    }
    let username = input.username.trim();
    if username.is_empty() || input.full_name.trim().is_empty() {
        bail!("Please enter the full name and a username.");
    }
    let conn = state.conn();
    if !input.campus_id.is_empty() {
        campus(&conn, &input.campus_id)?;
    }
    let id = input.id.clone().unwrap_or_default();
    if username_taken(&conn, username, &id)? {
        bail!("The username {username} is already in use.");
    }
    let now = now_ms();
    let id = if id.is_empty() {
        let pw = input.password.as_deref().unwrap_or("");
        validate_password(pw)?;
        let id = new_id();
        conn.execute(
            "INSERT INTO users (id, username, full_name, password_hash, role, active, campus_id, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8)",
            params![id, username, input.full_name.trim(), hash_password(pw)?, input.role, input.active as i64, input.campus_id, now],
        )?;
        log(&conn, &me, "Added user", &format!("{username} ({})", input.role))?;
        id
    } else {
        let keeps_admin = input.role == ADMIN && input.active && input.campus_id.is_empty();
        if !keeps_admin && active_admins_except(&conn, &id)? == 0 {
            bail!("There must always be at least one active administrator for all campuses.");
        }
        conn.execute(
            "UPDATE users SET username = ?1, full_name = ?2, role = ?3, active = ?4, campus_id = ?5, updated_at = MAX(?6, updated_at + 1) WHERE id = ?7",
            params![username, input.full_name.trim(), input.role, input.active as i64, input.campus_id, now, id],
        )?;
        if let Some(pw) = input.password.as_deref().filter(|p| !p.is_empty()) {
            validate_password(pw)?;
            conn.execute(
                "UPDATE users SET password_hash = ?1, updated_at = MAX(?2, updated_at + 1) WHERE id = ?3",
                params![hash_password(pw)?, now, id],
            )?;
        }
        log(&conn, &me, "Updated user", username)?;
        id
    };
    drop(conn);
    state.sync.notify_change();
    Ok(id)
}

#[tauri::command]
pub async fn delete_user(state: State<'_, AppState>, id: String) -> AppResult<()> {
    let me = state.require(ADMIN)?;
    if !me.all_campuses() {
        return Err(AppError::Forbidden);
    }
    if me.id == id {
        bail!("You cannot remove your own account.");
    }
    let conn = state.conn();
    if active_admins_except(&conn, &id)? == 0 {
        bail!("There must always be at least one active administrator for all campuses.");
    }
    let name: String = conn.query_row("SELECT username FROM users WHERE id = ?1", [&id], |r| r.get(0))?;
    soft_delete(&conn, "users", &id)?;
    log(&conn, &me, "Removed user", &name)?;
    drop(conn);
    state.sync.notify_change();
    Ok(())
}
