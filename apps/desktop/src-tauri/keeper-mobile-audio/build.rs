// No commands: the page never calls this plugin (the app's `audio_*`
// commands drive it from Rust), so it declares no permission either. On iOS
// this compiles the Swift package in ios/; on Android it hands android/ to
// the app's generated Gradle project.
const COMMANDS: &[&str] = &[];

fn main() {
    tauri_plugin::Builder::new(COMMANDS).android_path("android").ios_path("ios").build();
}
