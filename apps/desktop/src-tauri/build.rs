// The hosted app the window loads is fixed at build time: prod by default,
// another environment with `KEEPER_APP_URL=https://… cargo tauri build`
// (see ../README.md). It is checked here so a bad value fails the build, not
// the first launch.

fn main() {
    println!("cargo:rerun-if-env-changed=KEEPER_APP_URL");
    // Set but empty (a workflow run without the input) means the default.
    if let Some(url) = std::env::var("KEEPER_APP_URL").ok().filter(|u| !u.is_empty()) {
        let ok = url.starts_with("https://")
            || url.starts_with("http://localhost:")
            || url.starts_with("http://127.0.0.1:");
        let bare = !url.contains('?') && !url.contains('#');
        if !ok || !bare {
            panic!("KEEPER_APP_URL must be an https:// origin (or http://localhost:<port>), got {url:?}");
        }
    }
    // The app's own commands (keeper-meetings KG-11), declared to the ACL so
    // each gets an `allow-<command>` permission and none is callable without
    // a capability granting it: the hosted page reaches them only through the
    // `keeper-audio` capability added at start (src/audio.rs, src/lib.rs).
    // Keep in step with `audio::COMMANDS` (a test compares them).
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&[
            "audio_start",
            "audio_stop",
            "audio_status",
            "audio_pending_chunks",
            "audio_chunk_bytes",
            "audio_chunk_done",
            "audio_wipe",
            // KG-12: the on-device transcription model (src/whisper.rs).
            "whisper_model_status",
            "whisper_model_download",
            "whisper_model_remove",
        ]),
    ))
    .expect("tauri-build failed")
}
