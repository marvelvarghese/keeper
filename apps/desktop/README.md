# apps/desktop — Memorize for macOS, Windows and Linux (and iOS and Android)

keeper-offline KN-6 (design §8). A [Tauri 2](https://v2.tauri.app) shell:
one window that loads the hosted app, plus deep links, a quick-note
shortcut, (keeper-meetings KG-11) native recording of calls and (KG-12)
transcription on the device, opt-in. The app itself is `apps/web-console-next`, unchanged: its service
worker and IndexedDB work in the system WebView, so the desktop app works
offline exactly as the web app does. There is no bundled copy of the app.
The same crate is the phone app (KG-13): see "Mobile" below.

```
apps/desktop/
  link-cases.json        keeper:// links → app addresses; both parsers are tested on it
  frontend/index.html    a placeholder Tauri embeds (never shown)
  scripts/make-icons.py  draws src-tauri/icons/ from the app's mark (stdlib only)
  scripts/static-export-spike.sh  KG-13's static-export spike (risk KG-D), reproducible
  src-tauri/
    Cargo.toml           the app, and the root of a Cargo workspace (members: keeper-audio, keeper-whisper, keeper-mobile-audio)
    .cargo/config.toml   GGML_NATIVE=OFF for whisper.cpp (KG-12); libopus's cmake toolchain for iOS (KG-13)
    build.rs             checks KEEPER_APP_URL; declares the audio_* and whisper_model_* commands to the ACL
    tauri.conf.json      name, identifier, bundle (macOS 13+, iOS 14+, Android 7 / SDK 24), the keeper scheme
    Info.plist           merged into the macOS (and iOS) bundle: the microphone's usage sentence
    Info.ios.plist       KG-13: background audio, the phone's microphone sentence, app-bound domains
    mobile/cmake/        KG-13: libopus's CMake toolchain files for the iOS simulator and device
    src/mobile_audio.rs  KG-13: the phones' microphone as keeper-audio's push source
    keeper-mobile-audio/ KG-13: the Tauri plugin (Swift: AVAudioEngine; Kotlin: AudioRecord in a foreground service)
    src/lib.rs           windows, deep links, the shortcut, the plugins, the audio capability
    src/links.rs         the keeper:// parser
    src/audio.rs         the audio_* commands and audio://chunk, audio://pcm, audio://device-segment events (KG-11, KG-12)
    src/whisper.rs       the whisper_model_* commands and whisper://progress (KG-12)
    keeper-audio/        native capture: sources, mixer, Opus/WebM chunks, the disk outbox,
                         the transcription worker (no engine in it)
    keeper-whisper/      whisper.cpp (whisper-rs) and the model's pinned, verified download (KG-12)
    icons/
```

**Not an Orun component, not a pnpm package.** There is no `component.yaml`
(the orun pipeline builds Workers and the console, not Rust) and no
`package.json` (pnpm's `apps/*` glob skips a directory without one, so the
lockfile, `turbo run build|typecheck|lint|test` and every orun lane are
untouched). It is built only by `.github/workflows/desktop.yml`.

## What it does

- **The window** loads `https://keeper-web-console-next-prod.cookpool.workers.dev`
  (a build for another environment: below). It remembers its size and place
  (`tauri-plugin-window-state`); the title bar is the system's. The page's
  origin is the hosted app's, so the edge's CORS list does not change.
- **Deep links.** `keeper://w/<workspace>/p/<pg_…>` opens that page in the
  window, `keeper://w/<workspace>/home` the workspace's Home. Anything else is
  ignored: the slug must be a workspace slug (`[a-z0-9-]`, ≤ 63), the page
  id `pg_` and 32 lowercase hex, and nothing else may follow (no query,
  fragment, user, port or other host). A link that starts a second copy of
  the app is handed to the running one (`tauri-plugin-single-instance`), which
  navigates and comes to the front. Inside the app, a page's ⋯ menu and the
  sidebar's page menu offer **Copy desktop link** under Copy link (which
  keeps the https address); in a browser only Copy link shows.
- **Quick note.** Cmd+Shift+K (macOS) or Ctrl+Shift+K (Windows, Linux),
  anywhere, while the app runs, opens a small always-on-top window on the
  app's `/quick-note`: a title, a text box, Save (Cmd/Ctrl+Enter), Escape to
  dismiss. The note becomes a page at the top of the workspace last opened on
  this device, through the outbox like any page (client id, deterministic
  seed, the text written into the device copy), so it works offline and is
  sent when the network is back. Saving navigates to `/quick-note/done`,
  which the shell intercepts and answers by closing the window. If another
  app holds the shortcut, the app still runs without it. `/quick-note` also
  works in a browser, where Save opens the new page.

- **Recording a call** (keeper-meetings KG-11): below.

**Security.** The pages are remote. KN-6 gave them nothing native; KG-11
supersedes that with one narrow grant, the `keeper-audio` capability, added
at start (`src/lib.rs`, `audio::capability`) because its origin is the
build's `KEEPER_APP_URL`:

| | |
|---|---|
| windows | `main` only (not the quick note) |
| `remote.urls` | `<app origin>/*` only; `local: false` (not the bundled placeholder) |
| permissions | `allow-audio-start`, `-stop`, `-status`, `-pending-chunks`, `-chunk-bytes`, `-chunk-done`, `-wipe`; `core:event:allow-listen`, `core:event:allow-unlisten` |

`app.security.capabilities` in `tauri.conf.json` stays empty and
`withGlobalTauri` stays off. Tauri 2 injects `window.__TAURI_INTERNALS__`
into every page regardless, so the injection is not the gate — the ACL is:
`build.rs` declares the seven commands (`AppManifest::commands`), which makes
Tauri check every app command against a capability, and plugin commands are
always checked. So the app's own pages can call exactly those commands and
listen to events; another site the window navigates to, the quick-note
window and the placeholder can call nothing. There is no fs, shell, http,
opener or other plugin permission, and the page cannot emit events to Rust.
The commands take a meeting id (`mtg_<32 hex>`, checked before it becomes a
path), a seq (a number) and two booleans; they can read and delete only the
chunks under `<app data>/audio/`. Starting a capture opens the mic (the OS
asks, and shows its indicator) and system audio (macOS asks for Screen
Recording) — what a page can already do in a browser with `getUserMedia` and
`getDisplayMedia`.

The app detects the shell by `window.__TAURI_INTERNALS__` (Tauri's own) or
`window.__KEEPER_DESKTOP__` (an initialization script of ours); see
`src/lib/desktop.ts` in the app, and `src/lib/meetings/native-capture.ts`
for the recording bridge.

## Recording a call (KG-11)

Inside the desktop app, Record on a meeting page captures natively instead
of with `getUserMedia`/`getDisplayMedia` + MediaRecorder; in a browser
nothing changes. "Include the call's audio" (the browser's "Share a tab's
audio") adds the system's audio to the microphone.

```
mic (cpal) ─────────────┐ each: to mono, to 16 kHz, into its own buffer
system audio ───────────┘
  macOS 13+  ScreenCaptureKit, audio only (this app's own audio excluded)
  Windows    WASAPI loopback on the default output device (cpal)
  Linux      a PulseAudio/PipeWire "monitor" input if ALSA lists one; else mic only
mixer (100 ms behind the clock, every 20 ms): sum → 16 kHz mono
  ├─ 30 s chunks: libopus 32 kb/s VoIP, 20 ms frames, written as a whole WebM
  │  file each → <app data>/audio/<mtg_…>/<seq>.webm + index.json → audio://chunk
  └─ 250 ms PCM16LE frames (base64) → audio://pcm → the live transcript, the meter
```

The page then reads a chunk (`audio_chunk_bytes`), uploads it through the
same queue as a browser chunk (`PUT …/meetings/{id}/audio/{seq}`, unchanged
server; offline, KG-10's audio store and outbox), and once it is safe — uploaded, or kept with its outbox op — calls `audio_chunk_done`, which deletes it. Chunks
wait on disk across a crash or a quit; the next recording of the same
meeting sends them first. Sign-out calls `audio_wipe` (stops any recording,
deletes `<app data>/audio/`). `<app data>` is
`~/Library/Application Support/ai.sourceplane.memorize` on macOS,
`%APPDATA%\ai.sourceplane.memorize` on Windows,
`~/.local/share/ai.sourceplane.memorize` on Linux.

Permissions per OS:

- **macOS.** The microphone (the system asks the first time; the sentence is
  in `Info.plist`). The call's audio needs **Screen Recording**: before the
  first recording with it, the app explains "Memorize needs Screen Recording
  permission to hear the call's audio. macOS will ask next.", then macOS
  asks. macOS applies a grant only after the app restarts; until then, or if
  refused, the recording is the microphone alone and the app says where to
  allow it (System Settings › Privacy & Security › Screen Recording).
- **Windows.** The microphone (Settings › Privacy › Microphone, "Let desktop
  apps access your microphone"). Loopback needs no permission. A call app
  set to play to a device other than the default is not heard.
- **Linux.** The microphone through ALSA. System audio only when the sound
  server's monitor source is visible to ALSA (PipeWire's or PulseAudio's
  ALSA plugin); otherwise the app records the mic and says so.

Signed builds (KN-7) will need the hardened runtime's
`com.apple.security.device.audio-input` entitlement on macOS.

Only CI compiles this: `cargo check --workspace --all-targets` and
`cargo test --workspace` on Ubuntu, macOS and Windows (the PR `check` job),
because each OS compiles only its own capture code. The unit tests cover the
mixer, the resampler, chunk rotation, an Opus tone round-tripped through the
WebM writer, the outbox and the recorder; a real call needs a person.

## Noticing a call (KG-20)

The app stays in the menu bar (macOS) or the tray (Windows, Linux) and
watches for calls. `src/calls.rs` asks the system every two seconds which
other apps are using the microphone, with no permission and no prompt:

| system | how |
|---|---|
| macOS | CoreAudio's `kAudioDevicePropertyDeviceIsRunningSomewhere` on the default input; the running apps (`ps -axco comm`) say which call app it likely is |
| Windows | the privacy registry `HKCU\…\CapabilityAccessManager\ConsentStore\microphone` (`LastUsedTimeStop` 0 = in use now), read with `reg query`, no window |
| Linux | `pactl list source-outputs` (PulseAudio or PipeWire), with each client's process |

A known call app (Zoom, Teams, Webex, Slack, FaceTime, Discord…) or a
browser holding the microphone for six seconds is a call; thirty quiet
seconds end it. Keeper's own recording is never one.

When a call starts, `src/call_watch.rs` opens a small window in the top-right
corner, above other windows, without taking focus, on the hosted app's
`/desktop/call`. The page names the calendar meeting on now (KG-15) and
answers by navigating to `/desktop/call/done?action=record&event=…`, which
the shell intercepts: the prompt closes, the main window comes forward and
is sent `call://record`, and the page there makes the meeting and presses
Record (the consent notice still shows the first time). The prompt window
has no IPC. If the call ends while Keeper records, the main window is sent
`call://ended` and the meeting bar offers to stop; on macOS, where the busy
microphone is then Keeper's own, it cannot tell and waits for Stop.

The icon's menu: Open Memorize, **Watch for calls** (on), **Record calls
automatically** (off: the prompt then records after five seconds unless
told not to), **Open at login** (off; started at login, the window stays
hidden), Quit. Closing the window hides it while watching is on. The
settings are kept in `<app data>/calls.json`.

## Transcribe on this device (KG-12)

The app can write a meeting's transcript itself, on the member's computer,
with [whisper.cpp](https://github.com/ggml-org/whisper.cpp) (through the
`whisper-rs` crate, in `src-tauri/keeper-whisper`). It is opt-in, from
Settings → My account → **Transcribe on this device** (shown only inside the
desktop app):

- **The model.** whisper.cpp's `ggml-base` (multilingual, 74 M parameters),
  **147,951,465 bytes (148 MB)**, downloaded only when the member presses
  Download, from the official Hugging Face repository at a pinned revision:
  `https://huggingface.co/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1/ggml-base.bin`.
  Its SHA-256, `60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe`,
  is the file's Git LFS object id as the Hub's API lists it at that revision
  (also the `x-linked-etag` the URL answers with). The URL, size and hash are
  constants in `keeper-whisper/src/model.rs`; the page cannot name another.
  The download resumes a stopped one (a `Range` request on
  `<app data>/models/ggml-base.bin.part`), is hashed whole, and is renamed to
  `<app data>/models/ggml-base.bin` only if the hash matches (otherwise it is
  deleted); the model is hashed again each time it is loaded. **Remove**
  deletes it (and stops a download). Sign-out does not remove it: it is not
  the member's data.
- **Recording.** With the model there and the switch on, each 30 s chunk's
  16 kHz samples are kept beside it (`<seq>.pcm`, until transcribed) and
  queued on one background thread, which transcribes one chunk at a time
  (greedy, no context between chunks, up to four CPU threads, the meeting's
  language or auto-detect) and never holds up the capture. The segments go to
  the page as `audio://device-segment` (the transcript panel shows them,
  offline too) and are kept as `<seq>.transcript.json`; then the chunk is
  announced (`audio://chunk`, `transcript: "done"`). An app that quit with
  chunks waiting transcribes them at its next start.
- **Privacy.** When a chunk was transcribed here, **its audio never leaves
  the computer**: the page sends the segments instead
  (`PUT …/meetings/{id}/transcript/device/{seq}`, or a `transcript.device`
  outbox op while offline) and then deletes the audio from disk. No live
  transcript socket is opened for such a recording, since it would stream
  the audio to the server. A chunk the device could not transcribe (no
  model, an error, Stop waited two minutes for it) is uploaded as audio, as
  before, and the server transcribes it. Device transcription is not
  metered.
- **CPU only.** No GPU backend: whisper-rs-sys turns Metal off without its
  `metal` feature (macOS still uses Accelerate for BLAS), and CUDA/Vulkan
  are not enabled. `src-tauri/.cargo/config.toml` sets `GGML_NATIVE=OFF` so a
  build runs on any CPU of its architecture (and the universal macOS build
  can cross-compile its x86_64 half).

## Voice typing (KY-4)

Hold **Ctrl+Shift+Space** in a page, or press the microphone at its foot,
speak, and let go: the words are written at the cursor, as one undo step. Esc
drops them. It uses the model above (Settings → Meetings and calendars), works
offline, and is told the member's language and vocabulary (KV-3).

- `keeper-audio/src/dictation.rs` keeps what is heard **in memory**, two
  minutes at most, and drops it once it is text: no file, no upload, no log.
  Silence is not sent to the model, which would make words up. Fillers ("um",
  "euh") are taken out by a list for each language, not by a model.
- `src/dictation.rs` has the page's three commands, granted like the others:
  `dictation_start`, `dictation_stop` (answers `{text, cut}`), `dictation_cancel`.
- It does not start while a meeting is recorded, and a recording that starts
  ends it; so does closing the window. One that nobody ends (the page was loaded again) lets go of the
  microphone after 130 seconds. The call watch does not take it for a call.
- The model stays loaded for five minutes after the last use. In a 4-core
  container 9 seconds of speech took about a second to write, and half a second
  to a second more when the language had to be detected.

`dictates_real_speech` in `keeper-whisper` runs it on recordings, with the
model: `KEEPER_MODEL=…/ggml-base.bin KEEPER_WAVS=a.wav:b.wav cargo test --release -p
keeper-whisper dictates -- --ignored --nocapture` (16 kHz mono, 16 bits).

## Dictate into other apps (KY-5): not merged

The same, in any app: hold **Ctrl+Shift+Space**, speak, let go, and the words
are pasted at the cursor. **Off** until the member turns it on (Settings →
Meetings and calendars). On a Mac it needs **Accessibility**: Settings says why,
and then macOS asks. It waits for signed builds (KN-7): macOS may forget the
permission at each update of an unsigned one.

- `src/dictate_elsewhere.rs` takes the shortcut from the system only while this
  is on and the main window is not in front. One worker does what a hold asks
  for, in order (`src/hold.rs`), so two never paste over each other; a hold that
  has no end is over after two minutes, or when the main window comes to the
  front. A small window that takes no focus (`frontend/dictating.html`) says what
  is happening. Signing out turns it off.
- `keeper-paste` saves the clipboard, puts the text there marked as not to be
  remembered or sent to other devices, presses ⌘V or Ctrl+V, and puts the
  clipboard back, unless something else was copied since. Nothing is pasted when
  another app came to the front, the keys are still held, or the clipboard cannot
  be read, or holds files another app still has to give.
- **Password fields.** macOS: nothing is pasted while any app has secure input on.
  Windows: UI Automation is asked; a text field that says nothing of it is taken
  for a plain one, anything else that cannot tell is not pasted into. A password
  asked for in a terminal (`sudo`, `ssh`) is not a field, and is not noticed.
- An app that reads the clipboard later than half a second after the keys gets
  what was there before: a remote desktop, or an app that hangs. Formats an app
  offers and then does not give are not put back.
- What was said goes to the app's own page as `dictation://said`, for the page
  the member chose with "Keep what I dictate here", in any workspace of theirs.
  Without one it is kept nowhere.
- Linux is not offered it: Wayland gives an app no way to do it.

## Build and run

Needs Rust (stable, 1.88 or newer, `rustup`), Node, the Tauri CLI, cmake
(libopus and whisper.cpp are built from source) and libclang (whisper-rs-sys
runs bindgen; or set `WHISPER_DONT_GENERATE_BINDINGS=1` to use the bindings
the crate ships), and on Linux WebKitGTK and ALSA:
`libwebkit2gtk-4.1-dev libappindicator3-dev librsvg2-dev patchelf libxdo-dev
libasound2-dev libclang-dev`. See <https://v2.tauri.app/start/prerequisites/>.

```sh
cd apps/desktop
npm install --global @tauri-apps/cli@2.13.1   # or: cargo install tauri-cli --version "^2"
tauri dev                                      # opens prod
KEEPER_APP_URL=https://keeper-web-console-next-stage.cookpool.workers.dev tauri dev   # stage
tauri build --debug                            # a bundle for this machine
(cd src-tauri && cargo test --workspace)       # the link parser, the shell's checks, keeper-audio's and keeper-whisper's tests (no model needed)
```

`KEEPER_APP_URL` is read at build time (an `https://` origin, or
`http://localhost:<port>` for a local `next dev`); unset or empty means prod.
Remember that only stage can be signed in to today (STATE §2). Deep links in
`tauri dev`: on macOS the scheme is registered only by an installed bundle
(`tauri build`, then open the `.app`); on Linux and Windows the app registers
it at start.

## Release builds (CI)

Push a tag `desktop-v<version>` (keep `version` in `tauri.conf.json` and
`Cargo.toml` in step). `.github/workflows/desktop.yml` builds macOS (one
universal app, arm64 and x64), Windows (x64; NSIS and MSI) and Linux (x64; AppImage, .deb, .rpm) and
uploads them as workflow artefacts (`memorize-<platform>-<arch>-<bundle>`) and
to a **draft** pre-release named after the tag; nothing is published until
somebody publishes the draft. "Run workflow" on the Actions tab builds the
same without a release; its `app_url` input makes a stage build.

The builds are **unsigned**: on macOS, right-click the app and choose Open
the first time (or `xattr -dr com.apple.quarantine Memorize.app`); Windows
SmartScreen warns ("More info" → "Run anyway").

`Cargo.lock` is not committed yet: KN-6 was written on a machine without
Rust. The first `cargo` run makes it; commit it with the next change here.

## Mobile: iOS and Android (keeper-meetings KG-13)

The same crate is the phone app (Tauri 2's iOS and Android targets): one
window on the hosted app, the same `keeper-audio` capability and `audio_*`
commands, and the microphone recorded **natively** so an in-person meeting
goes on with the screen locked. The page (`native-capture.ts`) is unchanged
apart from knowing it is on a phone (`__KEEPER_DESKTOP__.platform` is `ios`
or `android`; `isMobileShell` in `src/lib/desktop.ts`): no "Include the
call's audio" switch, no Copy desktop link, the quick note is a page.

```
  page ── audio_start ─▶ audio.rs ─▶ MixedCapture(PushOpener)            (same Recorder, chunks, outbox)
                                       │ open_mic
                                       ▼
          keeper-mobile-audio plugin ── start {channel, sampleRate} ─▶ Swift / Kotlin
          (src/mobile_audio.rs)          ◀─ channel: {kind:"pcm", data(base64 PCM16LE), rate} ─┘
                                       │
          keeper-audio capture/push.rs: PCM16LE → f32 → 16 kHz → the mic's SourceBuffer → mixer
```

- **iOS** (`keeper-mobile-audio/ios`): `AVAudioSession` `.playAndRecord`
  (`mixWithOthers`, Bluetooth, speaker), an `AVAudioEngine` input tap at the
  hardware rate, mono PCM16LE to Rust; a phone call or Siri interrupts it
  (`interrupted`, then `resumed` and the engine restarts; the mixer fills
  the gap with silence, so the chunks stay on the meeting's clock); a route
  change restarts it on the new format. `src-tauri/Info.ios.plist` (merged
  by the CLI) adds `UIBackgroundModes` = `audio` (recording with the screen
  locked), the microphone sentence, and `WKAppBoundDomains` (prod and stage):
  WKWebView runs service workers only for app-bound domains, and the service
  worker is what opens the app offline.
- **Android** (`keeper-mobile-audio/android`): `AudioRecord` (mic, 16 kHz
  mono where offered, else 48 or 44.1 kHz), 250 ms blocks, on its own thread,
  inside `RecordingService`, a foreground service of type `microphone` with
  an ongoing "Recording a meeting" notification and a partial wake lock. The
  plugin's manifest (merged into the app's) declares `RECORD_AUDIO`,
  `FOREGROUND_SERVICE`, `FOREGROUND_SERVICE_MICROPHONE`, `POST_NOTIFICATIONS`
  (asked for on 13+, with the microphone; refusing it does not stop the
  recording) and `WAKE_LOCK`. The service starts when recording starts (the
  app is in front, as Android 14 requires) and stops with it.
- **No system audio** on either: a phone gives no app another app's audio
  (`systemUnavailable: unsupported`). **No on-device transcription** (KG-12
  is desktop only; the `whisper_model_*` commands are not registered on the
  phones, so Settings hides it): the chunks upload like the browser's, from
  the same disk outbox, on reconnect (KG-10).
- Not built for the phones: the quick-note window and shortcut, window
  state, single instance, `keeper-whisper`, cpal and ScreenCaptureKit (all
  behind `cfg(desktop)` / `cfg(not(any(android, ios)))`).

### Bundling: the static-export spike (risk KG-D) and why mobile loads the hosted app

Design §8 wants the phones to bundle the app (a Next static export) rather
than load the site. `scripts/static-export-spike.sh` tries it without
touching the real app: it copies `apps/web-console-next`, applies the overlay
a static export needs (`output: "export"`; a root layout without `headers()`
and `force-dynamic`, its config baked at build time; no manifest route
handler; one `_` placeholder per dynamic segment — `/w/_/home`, `/w/_/p/_`,
`/invite/_` — with the screens reading their ids from the address as KN-2
made them; `/w/[workspace]` as a client redirect) and runs `next build`.

What it found (2026-12-15):

- **The export builds**: 17 routes, 16 HTML documents, 16 MB (`out/`).
- **It runs**: served with the placeholder rewrite (`/w/<any>/p/<any>/…` →
  `/w/_/p/_/…`, both the HTML and the RSC `.txt`), `/login` renders and
  hydrates, and `/w/acme/p/pg_…` loads the page screen, which reads the real
  id from the address (signed out it sends you to
  `/login?next=%2Fw%2Facme%2Fp%2Fpg_…`, the real path). From
  `http://localhost:<port>` it reaches prod's API.
- **It cannot reach the API from inside the phone shell.** The bundle's
  origin there is `tauri://localhost` (iOS) or `http(s)://tauri.localhost`
  (Android), and api-edge's CORS allow-list (`apps/api-edge/src/cors.ts`)
  accepts the console's own hosts, `localhost` and https
  `CONSOLE_EXTRA_ORIGINS` only: a preflight from any of the three gets 204
  with no `Access-Control-Allow-Origin` (checked against prod). Changing
  the edge is outside KG-13's contract. OAuth sign-in would also need the
  identity worker to accept a callback to the bundle (prod lists no OAuth
  providers today, so email codes would do).

So **KG-13 takes the KG-D fallback: the phones load the hosted app**, like
the desktop, with KN's service worker for offline (on iOS through
`WKAppBoundDomains`, above). What the bundled path still needs, as its own
task: api-edge accepting `tauri://localhost` and `https://tauri.localhost`
(Android with `useHttpsScheme`); the overlay made a real second build of the
console (a `pageExtensions` or layout split, not a copy); `frontendDist`
pointing at the export, with the rewrite above in the shell (a custom
`tauri::Assets` or URI scheme); the deployEnv baked per build; and app-store
releases for every console change. App review: a phone app that is the
website in a window is what Apple's 4.2 rejects; native background
recording is the feature to put in front of reviewers (KG-14, risk KG-E).

### Building

CI: `.github/workflows/mobile.yml`. A pull request touching `src-tauri`
builds Android (Linux); a `mobile-v*` tag or "Run workflow" builds both. The
Xcode and Gradle projects (`src-tauri/gen/`) are **generated in CI** with
`tauri ios init` / `tauri android init` and never committed; everything the
app adds to them is merged by the CLI (`Info.ios.plist`, the plugin's
`AndroidManifest.xml`). Artefacts: `memorize-ios-simulator-arm64` (the
simulator `Memorize.app`, `xcrun simctl install booted Memorize.app`) and
`memorize-android-debug-arm64` (a debug APK, `adb install`). Unsigned: store
builds are KG-14.

Locally (needs Xcode with an iOS simulator, or the Android SDK, NDK and JDK
17; see <https://v2.tauri.app/start/prerequisites/#configure-for-mobile-targets>):

```sh
cd apps/desktop
rustup target add aarch64-apple-ios-sim aarch64-linux-android
tauri ios init && tauri ios dev                  # a simulator; libopus via src-tauri/mobile/cmake/ios-*.cmake
export NDK_HOME=… ANDROID_NDK_HOME=$NDK_HOME     # opusic-sys builds libopus with the NDK's toolchain
tauri android init && tauri android dev          # an emulator or a phone over adb
tauri android build --debug --apk --target aarch64
```

What only a real phone can verify: a meeting recorded for ten minutes with
the screen locked on both (iOS's background audio, Android's service and
wake lock), the upload on reconnect, an interruption by a call, and the app
opening offline (the service worker in WKWebView with app-bound domains; on
Android the WebView's).

## What KN-7 adds (owner-gated, risk KN-G)

Signing and notarising, once the owner has bought the certificates: an Apple
Developer ID (`APPLE_CERTIFICATE`, `APPLE_CERTIFICATE_PASSWORD`,
`APPLE_SIGNING_IDENTITY`, `APPLE_ID`, `APPLE_PASSWORD`, `APPLE_TEAM_ID`), a
Windows code-signing certificate, and the auto-updater
(`tauri-plugin-updater` from GitHub Releases, signed with
`TAURI_SIGNING_PRIVATE_KEY`). The workflow names them, commented out; none is
created or used by KN-6.

The bundle identifier `ai.sourceplane.memorize` is what signing and the
WebView's data directory hang on: settle it before KN-7. Changing it later
moves the app's local data (signed-in session, offline pages).

## Not here

- Native notifications for inbox entries (design §8) wait for keeper-collab's
  inbox, which does not exist yet.
- Links to other sites open inside the window (Tauri has no per-link
  "open in the browser" without IPC to the page); the app's own pages are
  the only thing the window is meant for.
- A bundled copy of the app on the phones (risk KG-D, above), on-device
  transcription on the phones, and store builds (KG-14).
