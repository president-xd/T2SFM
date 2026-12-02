//! Payment proofs (screenshots of bank transfers sent by parents).
//!
//! The picture itself is a separate file (app data folder `attachments`, and the
//! monthly "payment-proofs" releases of the school's repository); only a small record of it is in
//! the database, so thousands of screenshots never slow down saving the records online.

use crate::db::{log, new_id, now_ms};
use crate::error::{bail, AppError, AppResult};
use crate::state::{AppState, ACCOUNTANT, VIEWER};
use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use tauri::State;

const MAX_BYTES: usize = 8 * 1024 * 1024;

#[derive(Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ProofInput {
    pub file_name: String,
    /// The file's bytes, base64 encoded.
    pub data_base64: String,
}

fn kind_of(bytes: &[u8]) -> Option<(&'static str, &'static str)> {
    if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        Some(("image/jpeg", "jpg"))
    } else if bytes.starts_with(b"\x89PNG") {
        Some(("image/png", "png"))
    } else if bytes.len() > 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        Some(("image/webp", "webp"))
    } else if bytes.starts_with(b"%PDF") {
        Some(("application/pdf", "pdf"))
    } else {
        None
    }
}

pub fn proofs_dir(data_dir: &Path) -> PathBuf {
    data_dir.join("attachments")
}

pub fn local_path(data_dir: &Path, id: &str, mime: &str) -> PathBuf {
    let ext = match mime {
        "image/png" => "png",
        "image/webp" => "webp",
        "application/pdf" => "pdf",
        _ => "jpg",
    };
    proofs_dir(data_dir).join(format!("{id}.{ext}"))
}

/// Write the file to disk (safely) and record it against the payment.
pub fn save_proof(conn: &Connection, data_dir: &Path, payment_id: &str, proof: &ProofInput, user_id: &str) -> AppResult<String> {
    let bytes = STANDARD
        .decode(proof.data_base64.trim())
        .map_err(|_| AppError::msg("The screenshot could not be read. Please choose it again."))?;
    if bytes.is_empty() || bytes.len() > MAX_BYTES {
        bail!("The screenshot must be smaller than 8 MB.");
    }
    let Some((mime, _)) = kind_of(&bytes) else {
        bail!("Please attach a picture (JPG, PNG or WEBP) or a PDF.");
    };
    let id = new_id();
    let path = local_path(data_dir, &id, mime);
    std::fs::create_dir_all(proofs_dir(data_dir))?;
    let tmp = path.with_extension("part");
    std::fs::write(&tmp, &bytes)?;
    std::fs::rename(&tmp, &path)?;
    let now = now_ms();
    conn.execute(
        "INSERT INTO attachments (id, payment_id, file_name, mime, size, sha256, created_by, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8)",
        params![
            id,
            payment_id,
            proof.file_name.trim(),
            mime,
            bytes.len() as i64,
            format!("{:x}", Sha256::digest(&bytes)),
            user_id,
            now
        ],
    )?;
    Ok(id)
}

/// Add or replace the proof of an existing payment.
#[tauri::command]
pub async fn attach_payment_proof(state: State<'_, AppState>, payment_id: String, proof: ProofInput) -> AppResult<()> {
    let me = state.require(ACCOUNTANT)?;
    let mut conn = state.conn();
    let receipt: Option<String> =
        conn.query_row("SELECT receipt_no FROM payments WHERE id = ?1 AND deleted = 0", [&payment_id], |r| r.get(0)).optional()?;
    let Some(receipt) = receipt else { bail!("Receipt not found.") };
    let tx = conn.transaction()?;
    tx.execute(
        "UPDATE attachments SET deleted = 1, updated_at = MAX(?1, updated_at + 1) WHERE payment_id = ?2 AND deleted = 0",
        params![now_ms(), payment_id],
    )?;
    save_proof(&tx, &state.data_dir, &payment_id, &proof, &me.id)?;
    log(&tx, &me, "Attached payment proof", &receipt)?;
    tx.commit()?;
    drop(conn);
    state.sync.notify_change();
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProofData {
    pub file_name: String,
    pub mime: String,
    pub data_base64: String,
    pub added_by: String,
    pub added_at: i64,
}

/// The proof of a payment, fetched online when it was added on another computer.
#[tauri::command]
pub async fn payment_proof(state: State<'_, AppState>, payment_id: String) -> AppResult<Option<ProofData>> {
    state.require(VIEWER)?;
    let row: Option<(String, String, String, String, String, i64)> = state
        .conn()
        .query_row(
            "SELECT a.id, a.file_name, a.mime, a.drive_file_id, COALESCE(u.full_name, ''), a.created_at FROM attachments a
             LEFT JOIN users u ON u.id = a.created_by WHERE a.payment_id = ?1 AND a.deleted = 0 ORDER BY a.created_at DESC LIMIT 1",
            [&payment_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?)),
        )
        .optional()?;
    let Some((id, file_name, mime, drive_id, added_by, added_at)) = row else { return Ok(None) };
    let path = local_path(&state.data_dir, &id, &mime);
    if !path.exists() {
        if drive_id.is_empty() {
            bail!("This screenshot was added on another computer and has not been sent online yet. Please try again later.");
        }
        let bytes = crate::sync::download_cloud_file(&state, &drive_id).await?;
        std::fs::create_dir_all(proofs_dir(&state.data_dir))?;
        std::fs::write(&path, &bytes)?;
    }
    let bytes = std::fs::read(&path)?;
    Ok(Some(ProofData { file_name, mime, data_base64: STANDARD.encode(bytes), added_by, added_at }))
}

/// Proofs that exist on this computer but are not online yet: (id, mime, file name).
pub fn pending_uploads(conn: &Connection, data_dir: &Path) -> AppResult<Vec<(String, String, String, PathBuf)>> {
    let mut stmt = conn.prepare("SELECT id, mime, file_name FROM attachments WHERE deleted = 0 AND drive_file_id = ''")?;
    let rows = stmt
        .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?)))?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows
        .into_iter()
        .filter_map(|(id, mime, name)| {
            let p = local_path(data_dir, &id, &mime);
            p.exists().then_some((id, mime, name, p))
        })
        .collect())
}
