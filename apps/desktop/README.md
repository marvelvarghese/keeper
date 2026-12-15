# apps/desktop — Memorize for macOS, Windows and Linux

keeper-offline KN-6 (design §8). A [Tauri 2](https://v2.tauri.app) shell:
one window that loads the hosted app, plus deep links, a quick-note
shortcut, (keeper-meetings KG-11) native recording of calls and (KG-12)
transcription on the device, opt-in. The app itself is `apps/web-console-next`, unchanged: its service
worker and IndexedDB work in the system WebView, so the desktop app works
offline exactly as the web app does. There is no bundled copy of the app.

```
apps/desktop/
  link-cases.json        keeper:// links → app addresses; both parsers are tested on it
  frontend/index.html    a placeholder Tauri embeds (never shown)
  scripts/make-icons.py  draws src-tauri/icons/ from the app's mark (stdlib only)
  src-tauri/
    Cargo.toml           the app, and the root of a Cargo workspace (members: keeper-audio, keeper-whisper)
    .cargo/config.toml   GGML_NATIVE=OFF for whisper.cpp (KG-12)
    build.rs             checks KEEPER_APP_URL; declares the audio_* and whisper_model_* commands to the ACL
    tauri.conf.json      name, identifier, bundle (macOS 13+), the keeper scheme
    Info.plist           merged into the macOS bundle: the microphone's usage sentence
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
- The mobile targets (KG-13) will live in this Cargo workspace;
  `keeper-audio` and the audio commands are desktop-only for now.
- On-device transcription (`whisper-rs`, design §8) is not built.
