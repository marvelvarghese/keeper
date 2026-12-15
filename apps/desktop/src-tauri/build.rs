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
    tauri_build::build()
}
