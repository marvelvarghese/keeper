//! Native recording for the hosted page (keeper-meetings KG-11), and
//! on-device transcription (KG-12): the only IPC the page has.
//!
//! Thirteen commands and four events, granted by one capability (`lib.rs`,
//! [`capability`]) to the main window, and only while it shows the app's own
//! origin:
//!
//! | command | does |
//! |---|---|
//! | `audio_start {meetingId, firstSeq, mic, system, transcribe?, language?, offsetMs?}` | start recording; chunks are numbered from `firstSeq`; with `transcribe` (KG-12) and the model on disk, each chunk is transcribed on the device |
//! | `audio_stop` | stop; resolves once the last chunk is on disk (and, when transcribing, queued) |
//! | `audio_status` | recording or not, what was opened, the level, Screen Recording permission, whether the model is ready |
//! | `audio_pending_chunks` | every chunk on disk, with its transcript state (and segments when done) |
//! | `audio_chunk_bytes {meetingId, seq}` | one chunk's bytes (an ArrayBuffer) |
//! | `audio_chunk_done {meetingId, seq}` | safe elsewhere (uploaded, or its device transcript sent or queued): delete it |
//! | `audio_wipe` | sign-out: stop, and delete every chunk |
//! | `whisper_model_status` | KG-12: the model on this device (`whisper.rs`) |
//! | `whisper_model_download` | KG-12: download it (the URL is fixed in Rust), verify, keep |
//! | `whisper_model_remove` | KG-12: delete it |
//! | `dictation_start`, `dictation_stop`, `dictation_cancel` | KY-4: voice typing (`dictation.rs`) |
//! | `slides_start`, `slides_stop` | KY-3: the slides of the call's window (`slides.rs`) |
//!
//! | event (to the main window) | payload |
//! |---|---|
//! | `audio://chunk` | a [`PendingChunk`]: a chunk is on disk for the page (`transcript` `off`, `done` with `segments`, or `failed`) |
//! | `audio://pcm` | `{meetingId, data, source?}`: 250 ms of PCM16LE, base64, for the live transcript, and (KV-2) which source was loud |
//! | `audio://device-segment` | KG-12: a chunk's device segments `{meetingId, seq, offsetMs, durationMs, segments}` |
//! | `whisper://progress` | KG-12: the model download `{bytesDone, bytesTotal}` |
//!
//! What the page cannot do with them: name a path (a meeting id must be
//! `mtg_<32 hex>`, a seq is a number), name a URL (the model's is a constant
//! in keeper-whisper), read anything but the chunks it recorded, or reach any
//! other native API; there is no fs, shell, http or other plugin permission,
//! and `withGlobalTauri` stays off.
//!
//! ON THE PHONES (keeper-meetings KG-13) the same seven `audio_*` commands
//! and events, under the same capability, so the page's
//! `native-capture.ts` is unchanged: what differs is the source. The mic is
//! the app's native recorder (`mobile_audio.rs`, the `keeper-mobile-audio`
//! plugin), fed through keeper-audio's push source; there is no system audio
//! (`systemUnavailable: unsupported`) and no on-device transcription (the
//! `whisper_model_*` commands are not registered there, so the page hides
//! the setting, and `deviceTranscription` is false).

use std::path::PathBuf;
#[cfg(desktop)]
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex};

use base64::Engine;
use keeper_audio::activity::AudioSource;
use keeper_audio::capture::{screen_permission, Capture, CaptureOptions, CaptureReport, ScreenPermission};
use keeper_audio::outbox::{Outbox, PendingChunk};
use keeper_audio::recorder::{Recorder, RecorderEvents, RecordingOptions, TranscribeTap};
use keeper_audio::transcribe::{ChunkTranscript, TranscriptEvents};
#[cfg(desktop)]
use keeper_audio::dictation::Dictation;
#[cfg(desktop)]
use keeper_audio::transcribe::TranscribeWorker;
use keeper_audio::{CHUNK_CONTENT_TYPE, CHUNK_MS, SAMPLE_RATE};
#[cfg(desktop)]
use keeper_whisper::{ModelStore, WhisperProvider, BASE_MODEL};
use serde::Serialize;
use tauri::ipc::CapabilityBuilder;
use tauri::{AppHandle, EventTarget, Emitter, State, WebviewWindow};

pub const CHUNK_EVENT: &str = "audio://chunk";
pub const PCM_EVENT: &str = "audio://pcm";
/// KG-12: a chunk's segments, transcribed on the device (desktop only).
#[cfg_attr(mobile, allow(dead_code))]
pub const DEVICE_SEGMENT_EVENT: &str = "audio://device-segment";

/// The commands, as `build.rs` declares them to the ACL (each gets an
/// `allow-<command>` permission) and as the capability grants them.
pub const COMMANDS: &[&str] = &[
    "audio_start",
    "audio_stop",
    "audio_status",
    "audio_pending_chunks",
    "audio_chunk_bytes",
    "audio_chunk_done",
    "audio_wipe",
    // KG-12 (whisper.rs).
    "whisper_model_status",
    "whisper_model_download",
    "whisper_model_remove",
    // KY-4 (dictation.rs).
    "dictation_start",
    "dictation_stop",
    "dictation_cancel",
    // KY-3 (slides.rs).
    "slides_start",
    "slides_stop",
];

/// The capability's identifier.
pub const CAPABILITY: &str = "keeper-audio";

/// The capability: the commands, and listening to events, for the main
/// window while it shows `app_origin` (scheme, host and port; no other site
/// the window might navigate to, and no local page).
pub fn capability(app_origin: &str, window: &str) -> CapabilityBuilder {
    let mut cap = CapabilityBuilder::new(CAPABILITY)
        .remote(remote_pattern(app_origin))
        .local(false)
        .window(window);
    for command in COMMANDS {
        cap = cap.permission(format!("allow-{}", command.replace('_', "-")));
    }
    // `listen`/`unlisten` only: the page may not emit events to the app.
    cap.permission("core:event:allow-listen").permission("core:event:allow-unlisten")
}

/// The URL pattern for every page of one origin.
pub fn remote_pattern(app_origin: &str) -> String {
    format!("{}/*", app_origin.trim_end_matches('/'))
}

/// How a recording opens its sources: on the desktops the platform's
/// (`MixedCapture::new`), on the phones the native recorder (KG-13,
/// `mobile_audio::capture_factory`).
pub type CaptureFactory = Arc<dyn Fn() -> Box<dyn Capture> + Send + Sync>;

pub(crate) struct Inner {
    pub(crate) outbox: Arc<Outbox>,
    active: Mutex<Option<Recorder>>,
    capture: CaptureFactory,
    /// KG-12: the model on this device, and the worker that runs it.
    #[cfg(desktop)]
    pub(crate) models: ModelStore,
    #[cfg(desktop)]
    pub(crate) worker: Arc<TranscribeWorker>,
    /// KY-4: voice typing, with the same model.
    #[cfg(desktop)]
    pub(crate) dictation: Dictation,
    /// KY-3: the slides of the call's window.
    #[cfg(desktop)]
    pub(crate) slides: crate::slides::Slides,
    #[cfg(desktop)]
    pub(crate) downloading: AtomicBool,
    #[cfg(desktop)]
    pub(crate) cancel_download: AtomicBool,
}

/// The app's audio state: the outbox, the recording if one runs, and (KG-12)
/// the model and the transcription worker.
#[derive(Clone)]
pub struct AudioState(pub(crate) Arc<Inner>);

impl AudioState {
    /// `audio_root` is `<app data>/audio`, `models_root` `<app data>/models`;
    /// the worker's events go to `window`.
    #[cfg(desktop)]
    pub fn new(audio_root: PathBuf, models_root: PathBuf, app: AppHandle, window: &str) -> Self {
        use keeper_audio::capture::MixedCapture;
        let outbox = Arc::new(Outbox::new(audio_root));
        let models = ModelStore::new(models_root, BASE_MODEL);
        let events = Arc::new(Emit { app, window: window.to_string(), meeting_id: String::new() });
        let worker = Arc::new(TranscribeWorker::start(
            outbox.clone(),
            Arc::new(WhisperProvider::new(models.clone())),
            events,
        ));
        AudioState(Arc::new(Inner {
            outbox,
            active: Mutex::new(None),
            capture: Arc::new(|| Box::new(MixedCapture::new()) as Box<dyn Capture>),
            dictation: Dictation::new(
                Arc::new(|| Box::new(MixedCapture::new()) as Box<dyn Capture>),
                Arc::new(WhisperProvider::new(models.clone())),
            ),
            models,
            worker,
            slides: crate::slides::Slides::default(),
            downloading: AtomicBool::new(false),
            cancel_download: AtomicBool::new(false),
        }))
    }

    /// KG-13, the phones: `audio_root` is `<app data>/audio`; recordings
    /// open their sources with `capture` (the native microphone).
    #[cfg(mobile)]
    pub fn new_mobile(audio_root: PathBuf, capture: CaptureFactory) -> Self {
        AudioState(Arc::new(Inner {
            outbox: Arc::new(Outbox::new(audio_root)),
            active: Mutex::new(None),
            capture,
        }))
    }

    /// KG-12: transcribe what an earlier run left pending (the app quit
    /// mid-way). Without the model those chunks are marked failed and their
    /// audio is offered for upload instead.
    #[cfg(desktop)]
    pub fn resume_transcriptions(&self) {
        let n = self.0.worker.resume(&self.0.outbox);
        if n > 0 {
            eprintln!("memorize: transcribing {n} chunk(s) left from the last run");
        }
    }

    /// KG-20: whether Keeper itself is recording (the call watcher then
    /// leaves the microphone alone: the busy microphone is ours).
    #[cfg(desktop)]
    pub fn is_recording(&self) -> bool {
        self.0.active.lock().unwrap_or_else(|e| e.into_inner()).is_some()
    }

    /// KY-3: the call that is on, as the watcher noticed it.
    #[cfg(desktop)]
    pub fn note_call(&self, call: Option<crate::calls::CallApp>) {
        self.0.slides.note_call(call);
    }

    /// KY-3: the meeting that is being recorded.
    #[cfg(desktop)]
    pub fn recording_meeting(&self) -> Option<String> {
        self.0.active.lock().unwrap_or_else(|e| e.into_inner()).as_ref().map(|r| r.meeting_id().to_string())
    }

    /// KY-4: someone is dictating, so the busy microphone is ours.
    #[cfg(desktop)]
    pub fn is_dictating(&self) -> bool {
        self.0.dictation.is_running()
    }

    fn take_active(&self) -> Option<Recorder> {
        self.0.active.lock().unwrap_or_else(|e| e.into_inner()).take()
    }
}

/// Sends a recording's (and the worker's) events to one window.
struct Emit {
    app: AppHandle,
    window: String,
    meeting_id: String,
}

impl Emit {
    fn send<S: Serialize + Clone>(&self, event: &str, payload: S) {
        let _ = self.app.emit_to(EventTarget::webview_window(self.window.as_str()), event, payload);
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct PcmPayload<'a> {
    meeting_id: &'a str,
    /// PCM16LE, base64.
    data: String,
    /// KV-2: the source active in it (`null`: neither); absent when only one is recorded.
    #[serde(skip_serializing_if = "Option::is_none")]
    source: Option<Option<AudioSource>>,
}

impl RecorderEvents for Emit {
    fn chunk(&self, chunk: &PendingChunk) {
        self.send(CHUNK_EVENT, chunk);
    }

    fn pcm(&self, frame: &[u8], source: Option<Option<AudioSource>>) {
        let payload = PcmPayload {
            meeting_id: &self.meeting_id,
            data: base64::engine::general_purpose::STANDARD.encode(frame),
            source,
        };
        self.send(PCM_EVENT, payload);
    }

    fn error(&self, message: &str) {
        eprintln!("memorize: recording {}: {message}", self.meeting_id);
    }
}

impl TranscriptEvents for Emit {
    fn segments(&self, transcript: &ChunkTranscript) {
        self.send(DEVICE_SEGMENT_EVENT, transcript);
    }

    fn chunk(&self, chunk: &PendingChunk) {
        self.send(CHUNK_EVENT, chunk);
    }

    fn error(&self, message: &str) {
        eprintln!("memorize: device transcription: {message}");
    }
}

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn audio_start(
    app: AppHandle,
    window: WebviewWindow,
    state: State<'_, AudioState>,
    meeting_id: String,
    first_seq: u32,
    mic: bool,
    system: bool,
    transcribe: Option<bool>,
    language: Option<String>,
    offset_ms: Option<u64>,
) -> Result<CaptureReport, String> {
    let state = state.inner().clone();
    if state.0.active.lock().unwrap_or_else(|e| e.into_inner()).is_some() {
        return Err("a recording is already running".into());
    }
    // KY-4: the recording has the microphone; what was being dictated is dropped.
    #[cfg(desktop)]
    end_dictation(&state).await?;
    let events = Arc::new(Emit { app, window: window.label().to_string(), meeting_id: meeting_id.clone() });
    let outbox = state.0.outbox.clone();
    // KG-12: only with the model on disk; otherwise the audio goes up as before.
    #[cfg(desktop)]
    let tap = (transcribe == Some(true) && state.0.models.ready_path().is_some())
        .then(|| TranscribeTap { worker: state.0.worker.clone(), language: language.filter(|l| !l.is_empty()) });
    // KG-13: no on-device transcription on the phones; the audio goes up.
    #[cfg(mobile)]
    let tap: Option<TranscribeTap> = {
        let _ = (transcribe, language);
        None
    };
    let recording = RecordingOptions { offset_ms: offset_ms.unwrap_or(0), transcribe: tap };
    let capture = (state.0.capture)();
    // Opening devices blocks (on macOS and the phones, on the permission prompts).
    let recorder = tauri::async_runtime::spawn_blocking(move || {
        Recorder::start_with(capture, &meeting_id, first_seq, CaptureOptions { mic, system }, recording, outbox, events)
    })
    .await
    .map_err(err)?
    .map_err(err)?;
    let report = recorder.report().clone();
    // Two starts raced: keep the first.
    let second = {
        let mut active = state.0.active.lock().unwrap_or_else(|e| e.into_inner());
        if active.is_some() {
            Some(recorder)
        } else {
            *active = Some(recorder);
            None
        }
    };
    if let Some(recorder) = second {
        let _ = tauri::async_runtime::spawn_blocking(move || recorder.stop());
        return Err("a recording is already running".into());
    }
    // And one that began while the devices were opened, when nothing was
    // recorded yet; from here on none does.
    #[cfg(desktop)]
    end_dictation(&state).await?;
    Ok(report)
}

/// KY-4. It may wait for a microphone that is being opened, so not on the runtime's threads.
#[cfg(desktop)]
async fn end_dictation(state: &AudioState) -> Result<(), String> {
    let state = state.clone();
    tauri::async_runtime::spawn_blocking(move || state.0.dictation.cancel(None)).await.map_err(err)?;
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StopReport {
    stopped: bool,
    meeting_id: Option<String>,
}

#[tauri::command]
pub async fn audio_stop(state: State<'_, AudioState>) -> Result<StopReport, String> {
    let active = state.take_active();
    // KY-3: taken first, so slides that start just now find no recording.
    #[cfg(desktop)]
    {
        let state = state.inner().clone();
        tauri::async_runtime::spawn_blocking(move || state.0.slides.stop()).await.map_err(err)?;
    }
    let Some(recorder) = active else {
        return Ok(StopReport { stopped: false, meeting_id: None });
    };
    let meeting_id = recorder.meeting_id().to_string();
    tauri::async_runtime::spawn_blocking(move || recorder.stop()).await.map_err(err)?;
    Ok(StopReport { stopped: true, meeting_id: Some(meeting_id) })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    recording: bool,
    meeting_id: Option<String>,
    report: Option<CaptureReport>,
    level: f32,
    /// `macos`, `windows`, `linux`; on the phones (KG-13) `ios`, `android`.
    platform: &'static str,
    screen_permission: ScreenPermission,
    content_type: &'static str,
    sample_rate: u32,
    chunk_ms: u32,
    /// KG-12: the model is on disk, so a recording can be transcribed here.
    device_transcription: bool,
    /// KG-12: the running recording is being transcribed here.
    transcribing: bool,
    /// KY-4: this build has the dictation commands.
    dictation: bool,
    /// KY-3: this app offers the slides of the call's window.
    slides: bool,
}

#[tauri::command]
pub fn audio_status(state: State<'_, AudioState>) -> Status {
    let active = state.0.active.lock().unwrap_or_else(|e| e.into_inner());
    Status {
        recording: active.is_some(),
        meeting_id: active.as_ref().map(|r| r.meeting_id().to_string()),
        report: active.as_ref().map(|r| r.report().clone()),
        level: active.as_ref().map(|r| r.level()).unwrap_or(0.0),
        platform: std::env::consts::OS,
        screen_permission: screen_permission(),
        content_type: CHUNK_CONTENT_TYPE,
        sample_rate: SAMPLE_RATE,
        chunk_ms: CHUNK_MS,
        device_transcription: device_transcription(&state),
        transcribing: active.as_ref().is_some_and(|r| r.transcribing()),
        dictation: cfg!(desktop),
        #[cfg(desktop)]
        slides: crate::slides::offered(),
        #[cfg(mobile)]
        slides: false,
    }
}

/// KG-12: the model is on disk. Never on the phones (KG-13).
fn device_transcription(state: &AudioState) -> bool {
    #[cfg(desktop)]
    {
        state.0.models.ready_path().is_some()
    }
    #[cfg(mobile)]
    {
        let _ = state;
        false
    }
}

#[tauri::command]
pub async fn audio_pending_chunks(state: State<'_, AudioState>) -> Result<Vec<PendingChunk>, String> {
    state.0.outbox.pending().map_err(err)
}

#[tauri::command]
pub async fn audio_chunk_bytes(
    state: State<'_, AudioState>,
    meeting_id: String,
    seq: u32,
) -> Result<tauri::ipc::Response, String> {
    let bytes = state.0.outbox.read(&meeting_id, seq).map_err(err)?;
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
pub async fn audio_chunk_done(state: State<'_, AudioState>, meeting_id: String, seq: u32) -> Result<bool, String> {
    state.0.outbox.done(&meeting_id, seq).map_err(err)
}

/// Sign-out: stop any recording (its last chunk is written, then deleted
/// with the rest) and delete every chunk. The model is not the member's
/// data and stays (Settings removes it).
#[tauri::command]
pub async fn audio_wipe(state: State<'_, AudioState>) -> Result<(), String> {
    #[cfg(desktop)]
    end_dictation(state.inner()).await?;
    let active = state.take_active();
    #[cfg(desktop)]
    {
        let state = state.inner().clone();
        tauri::async_runtime::spawn_blocking(move || state.0.slides.stop()).await.map_err(err)?;
    }
    if let Some(recorder) = active {
        tauri::async_runtime::spawn_blocking(move || recorder.stop()).await.map_err(err)?;
    }
    state.0.outbox.wipe().map_err(err)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_pattern_covers_one_origin() {
        assert_eq!(
            remote_pattern("https://keeper-web-console-next-prod.cookpool.workers.dev"),
            "https://keeper-web-console-next-prod.cookpool.workers.dev/*"
        );
        assert_eq!(remote_pattern("http://localhost:3000/"), "http://localhost:3000/*");
    }

    #[test]
    fn every_command_is_declared_to_the_acl() {
        // build.rs passes the same list (it cannot import this module); keep them equal.
        let build_rs = include_str!("../build.rs");
        for command in COMMANDS {
            assert!(build_rs.contains(&format!("\"{command}\"")), "{command} missing from build.rs");
        }
    }

    #[test]
    fn every_command_is_registered_with_the_handler() {
        let lib_rs = include_str!("lib.rs");
        for command in COMMANDS {
            let module = match command.split('_').next() {
                Some("whisper") => "whisper",
                Some("dictation") => "dictation",
                Some("slides") => "slides",
                _ => "audio",
            };
            assert!(lib_rs.contains(&format!("{module}::{command},")), "{command} missing from the invoke handler");
        }
    }
}
