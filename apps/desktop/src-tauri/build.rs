// The hosted app the window loads is fixed at build time: prod by default,
// another environment with `KEEPER_APP_URL=https://… cargo tauri build`
// (see ../README.md). It is checked here so a bad value fails the build, not
// the first launch.

fn main() {
    println!("cargo:rerun-if-env-changed=KEEPER_APP_URL");
    println!("cargo:rerun-if-changed=app-url.txt");
    // The URL comes from KEEPER_APP_URL, or else from app-url.txt beside
    // Cargo.toml (gitignored; written by the workflows). The file exists
    // because an iOS build runs cargo from Xcode's build phase, which does not
    // pass the workflow's environment on: the KG-13 simulator build opened
    // prod although the run asked for stage. Set but empty means the default.
    let from_env = std::env::var("KEEPER_APP_URL").ok().filter(|u| !u.trim().is_empty());
    let from_file = std::fs::read_to_string("app-url.txt")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|u| !u.is_empty());
    if let Some(url) = from_env.or(from_file) {
        let url = url.trim().to_string();
        let ok = url.starts_with("https://")
            || url.starts_with("http://localhost:")
            || url.starts_with("http://127.0.0.1:");
        let bare = !url.contains('?') && !url.contains('#');
        if !ok || !bare {
            panic!("KEEPER_APP_URL must be an https:// origin (or http://localhost:<port>), got {url:?}");
        }
        // What the app reads with option_env!("KEEPER_APP_URL"), whichever
        // source it came from.
        println!("cargo:rustc-env=KEEPER_APP_URL={url}");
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
            // KY-4: voice typing (src/dictation.rs).
            "dictation_start",
            "dictation_stop",
            "dictation_cancel",
            // KY-3: the slides of the call's window (src/slides.rs).
            "slides_start",
            "slides_stop",
        ]),
    ))
    .expect("tauri-build failed")
}
