mod academics;
mod attachments;
mod auth;
mod backup;
mod bank;
mod billing;
pub mod db;
mod error;
mod excel;
mod expenses;
mod fees;
mod github;
pub mod ledger;
mod payments;
mod reports;
mod settings;
mod setup_file;
mod state;
mod students;
mod sync;

#[cfg(test)]
mod tests;

use state::AppState;
use std::io::Write;
use std::sync::atomic::Ordering;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{Emitter, Manager};

/// Write unexpected errors to logs\crash-log.txt so problems can be looked into later.
fn install_crash_log(dir: std::path::PathBuf) {
    let logs = dir.join("logs");
    let _ = std::fs::create_dir_all(&logs);
    let default = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(logs.join("crash-log.txt")) {
            let _ = writeln!(f, "[{}] {info}", chrono::Local::now().format("%Y-%m-%d %H:%M:%S"));
        }
        default(info);
    }));
}

pub fn run() {
    // Run by the uninstaller: forget the access token saved on this computer, then stop.
    if std::env::args().any(|a| a == "--forget-connection") {
        github::forget_all();
        return;
    }
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            // Opening the app a second time just brings the existing window forward.
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.set_focus();
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            // FMS_DATA_DIR lets testers use a separate folder so test data never mixes with real records.
            let data_dir = match std::env::var("FMS_DATA_DIR") {
                Ok(dir) if !dir.trim().is_empty() => std::path::PathBuf::from(dir),
                _ => app.path().app_data_dir()?,
            };
            std::fs::create_dir_all(&data_dir)?;
            install_crash_log(data_dir.clone());
            let _ = std::fs::remove_dir_all(data_dir.join("sync-tmp"));
            let (conn, recovery) = backup::open_or_quarantine(&data_dir)?;
            let connected = recovery.is_none() && sync::is_linked(&conn);
            app.manage(AppState {
                db: Mutex::new(conn),
                session: Mutex::new(None),
                data_dir,
                // FMS_CLOUD_SPACE: testers keep their online test records apart from the school's.
                sync: Arc::new(match std::env::var("FMS_CLOUD_SPACE") {
                    Ok(p) if !p.trim().is_empty() => sync::SyncShared::with_space(connected, sync::Space::named(&p), None),
                    _ => sync::SyncShared::new(connected),
                }),
                reset_ok: Mutex::new(None),
                recovery: Mutex::new(recovery),
            });
            sync::spawn_loop(app.handle().clone());
            backup::spawn_backup_loop(app.handle().clone());
            Ok(())
        })
        .on_window_event(|window, event| {
            // Before closing: save the latest backup and send anything new online (up to 30 seconds).
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                let app = window.app_handle().clone();
                let state = app.state::<AppState>();
                if state.sync.closing.load(Ordering::SeqCst) {
                    return; // second click on X: close right away
                }
                if state.recovery.lock().unwrap_or_else(|e| e.into_inner()).is_some() {
                    return;
                }
                api.prevent_close();
                state.sync.closing.store(true, Ordering::SeqCst);
                let _ = app.emit("app-closing", ());
                tauri::async_runtime::spawn(async move {
                    {
                        let state = app.state::<AppState>();
                        let _ = backup::save_latest(&state);
                    }
                    let needs_upload = {
                        let state = app.state::<AppState>();
                        state.sync.connected.load(Ordering::SeqCst) && sync::has_pending(&app)
                    };
                    if needs_upload {
                        let _ = tokio::time::timeout(Duration::from_secs(30), sync::run_sync(&app)).await;
                    }
                    app.exit(0);
                });
            }
        })
        .invoke_handler(tauri::generate_handler![
            auth::app_status,
            auth::setup_school,
            auth::login,
            auth::logout,
            auth::change_password,
            auth::reset_password_after_check,
            auth::reset_candidates,
            auth::list_users,
            auth::list_user_names,
            auth::save_user,
            auth::delete_user,
            auth::list_campuses,
            auth::switch_campus,
            auth::save_campus,
            auth::delete_campus,
            settings::get_settings,
            settings::save_settings,
            academics::list_classes,
            academics::save_class,
            academics::delete_class,
            academics::list_fee_heads,
            academics::save_fee_head,
            academics::delete_fee_head,
            academics::get_fee_structure,
            academics::save_fee_structure,
            students::list_students,
            students::get_student,
            students::next_admission_no,
            students::save_student,
            students::delete_student,
            students::promote_students,
            fees::promote_session,
            fees::apply_class_fee_to_students,
            fees::set_student_fee_cmd,
            bank::list_bank_accounts,
            bank::save_bank_account,
            bank::delete_bank_account,
            attachments::attach_payment_proof,
            attachments::payment_proof,
            setup_file::inspect_setup_file,
            setup_file::setup_from_file,
            sync::cloud_find_setup_file,
            sync::cloud_fetch_setup_file,
            billing::generate_vouchers,
            billing::list_invoices,
            billing::voucher_docs,
            billing::get_invoice_items,
            billing::delete_invoice,
            billing::add_charges,
            billing::delete_charge,
            billing::student_account,
            payments::list_payments,
            payments::collect_info,
            payments::collect_payment,
            payments::void_payment,
            payments::receipt_doc,
            expenses::list_expenses,
            expenses::expense_categories,
            expenses::save_expense,
            expenses::delete_expense,
            reports::dashboard,
            reports::campus_overview,
            reports::report_collection,
            reports::report_defaulters,
            reports::report_monthly,
            reports::report_classes,
            reports::report_fee_heads,
            reports::report_income_expense,
            reports::list_activity,
            excel::export_xlsx,
            excel::save_pdf_file,
            excel::students_template,
            excel::import_students,
            backup::backup_info,
            backup::backup_now,
            backup::set_backup_folder,
            backup::backup_export,
            backup::backup_restore,
            backup::recovery_info,
            backup::recover_from_backup,
            backup::recover_from_cloud_cmd,
            backup::recover_start_fresh,
            sync::cloud_status_cmd,
            sync::cloud_connect,
            sync::cloud_save_link,
            sync::cloud_use_built_in,
            sync::cloud_resolve,
            sync::cloud_disconnect,
            sync::sync_now,
            sync::cloud_verify_owner,
            sync::list_cloud_backups,
            sync::restore_cloud_backup,
        ])
        .run(tauri::generate_context!())
        .expect("error while running The Smart School Fees");
}
