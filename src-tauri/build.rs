fn main() {
    // Re-run when the embedded Google OAuth client changes (see docs/GOOGLE_SETUP.md).
    println!("cargo:rerun-if-env-changed=FMS_GOOGLE_CLIENT_ID");
    println!("cargo:rerun-if-env-changed=FMS_GOOGLE_CLIENT_SECRET");
    tauri_build::build()
}
