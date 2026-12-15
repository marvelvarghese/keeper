//! The model: where it comes from, where it is kept, and its download.
//!
//! ```text
//! <app data>/models/
//!   ggml-base.bin         the model, only ever written by a rename after its
//!                         SHA-256 matched
//!   ggml-base.bin.part    a download in progress (resumed with a Range
//!                         request, from where it stopped)
//! ```
//!
//! Nothing is downloaded unless the member asks (Settings → Transcribe on
//! this device). The URL, size and hash are constants here, never taken from
//! the page. A finished download is hashed whole before it is renamed into
//! place; a mismatch deletes it. [`Fetcher`] is the network, so the state
//! machine is tested with a fake one.

use std::fs::{self, File, OpenOptions};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};

use serde::Serialize;
use sha2::{Digest, Sha256};

/// One model file, pinned.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ModelSpec {
    pub name: &'static str,
    pub file_name: &'static str,
    pub url: &'static str,
    /// Lowercase hex.
    pub sha256: &'static str,
    pub bytes: u64,
}

/// whisper.cpp's `base` model, multilingual (74 M parameters, 141 MiB),
/// from the official `ggerganov/whisper.cpp` repository on Hugging Face at a
/// fixed revision. The hash is the file's Git LFS object id (its SHA-256),
/// as the repository's API lists it at that revision.
pub const BASE_MODEL: ModelSpec = ModelSpec {
    name: "base",
    file_name: "ggml-base.bin",
    url: "https://huggingface.co/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1/ggml-base.bin",
    sha256: "60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe",
    bytes: 147_951_465,
};

/// Where a model stands on this device.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ModelState {
    /// Nothing on disk.
    Absent,
    /// A download stopped part-way; it resumes from `bytes_done`.
    Partial,
    /// Downloaded and verified.
    Ready,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelStatus {
    pub name: &'static str,
    pub state: ModelState,
    pub bytes_done: u64,
    pub bytes_total: u64,
    pub url: &'static str,
    pub sha256: &'static str,
}

/// Why a download did not finish.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DownloadError {
    /// The network failed or answered something else; what was fetched is kept.
    Network(String),
    /// The file did not hash to the pinned SHA-256; it was deleted.
    Mismatch { got: String },
    /// The download was cancelled; what was fetched is kept.
    Cancelled,
    /// Reading or writing the models directory.
    Disk(String),
}

impl std::fmt::Display for DownloadError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            DownloadError::Network(m) => write!(f, "network: {m}"),
            DownloadError::Mismatch { got } => write!(f, "the download did not match its checksum (got {got})"),
            DownloadError::Cancelled => write!(f, "cancelled"),
            DownloadError::Disk(m) => write!(f, "disk: {m}"),
        }
    }
}

impl std::error::Error for DownloadError {}

impl From<std::io::Error> for DownloadError {
    fn from(e: std::io::Error) -> Self {
        DownloadError::Disk(e.to_string())
    }
}

/// An HTTP answer, as far as the download needs it.
pub struct FetchResponse {
    /// 200 (the whole file), 206 (from the offset asked), anything else refused.
    pub status: u16,
    pub body: Box<dyn Read>,
}

/// The network.
pub trait Fetcher {
    /// GET `url`, from byte `from` (a `Range: bytes=<from>-` when not 0).
    fn get(&self, url: &str, from: u64) -> Result<FetchResponse, String>;
}

/// SHA-256 of a file, lowercase hex.
pub fn sha256_file(path: &Path) -> std::io::Result<String> {
    let mut file = File::open(path)?;
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; 1 << 20];
    loop {
        let n = file.read(&mut buf)?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(hex(&hasher.finalize()))
}

/// Bytes as lowercase hex.
pub fn hex(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        out.push_str(&format!("{b:02x}"));
    }
    out
}

/// Whether the file hashes to `expected` (hex, any case).
pub fn verify_sha256(path: &Path, expected: &str) -> std::io::Result<bool> {
    Ok(sha256_file(path)?.eq_ignore_ascii_case(expected))
}

/// The models directory (`<app data>/models`).
#[derive(Debug, Clone)]
pub struct ModelStore {
    dir: PathBuf,
    spec: ModelSpec,
}

impl ModelStore {
    pub fn new(dir: impl Into<PathBuf>, spec: ModelSpec) -> Self {
        ModelStore { dir: dir.into(), spec }
    }

    pub fn spec(&self) -> &ModelSpec {
        &self.spec
    }

    /// The verified model's path (whether or not it is there).
    pub fn path(&self) -> PathBuf {
        self.dir.join(self.spec.file_name)
    }

    fn part_path(&self) -> PathBuf {
        self.dir.join(format!("{}.part", self.spec.file_name))
    }

    fn len(path: &Path) -> Option<u64> {
        fs::metadata(path).ok().filter(|m| m.is_file()).map(|m| m.len())
    }

    /// Ready when the model is there at its size (it was hashed before it
    /// was put there); partial when a download stopped part-way.
    pub fn status(&self) -> ModelStatus {
        let (state, done) = match Self::len(&self.path()) {
            Some(n) if n == self.spec.bytes => (ModelState::Ready, n),
            _ => match Self::len(&self.part_path()) {
                Some(n) if n > 0 => (ModelState::Partial, n.min(self.spec.bytes)),
                _ => (ModelState::Absent, 0),
            },
        };
        ModelStatus {
            name: self.spec.name,
            state,
            bytes_done: done,
            bytes_total: self.spec.bytes,
            url: self.spec.url,
            sha256: self.spec.sha256,
        }
    }

    /// The model's path when it is ready.
    pub fn ready_path(&self) -> Option<PathBuf> {
        (self.status().state == ModelState::Ready).then(|| self.path())
    }

    /// Delete the model and any partial download.
    pub fn remove(&self) -> std::io::Result<()> {
        for path in [self.path(), self.part_path()] {
            match fs::remove_file(&path) {
                Ok(()) => {}
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                Err(e) => return Err(e),
            }
        }
        Ok(())
    }

    /// Download the model (resuming a partial one), verify it, and put it in
    /// place. `progress(done, total)` is called as bytes arrive; `cancel`
    /// stops between reads.
    pub fn download(
        &self,
        fetcher: &dyn Fetcher,
        progress: &mut dyn FnMut(u64, u64),
        cancel: &AtomicBool,
    ) -> Result<(), DownloadError> {
        let total = self.spec.bytes;
        if self.status().state == ModelState::Ready {
            progress(total, total);
            return Ok(());
        }
        fs::create_dir_all(&self.dir)?;
        let part = self.part_path();
        let mut have = Self::len(&part).unwrap_or(0);
        if have > total {
            fs::remove_file(&part)?;
            have = 0;
        }

        if have < total {
            let response = fetcher.get(self.spec.url, have).map_err(DownloadError::Network)?;
            let mut file = match response.status {
                206 if have > 0 => OpenOptions::new().append(true).open(&part)?,
                200 => {
                    // The whole file (a server, or a redirect, that ignored the range).
                    have = 0;
                    File::create(&part)?
                }
                status => return Err(DownloadError::Network(format!("HTTP {status}"))),
            };
            progress(have, total);
            let mut body = response.body;
            let mut buf = vec![0u8; 256 * 1024];
            loop {
                if cancel.load(Ordering::Relaxed) {
                    file.flush()?;
                    return Err(DownloadError::Cancelled);
                }
                let n = body.read(&mut buf).map_err(|e| DownloadError::Network(e.to_string()))?;
                if n == 0 {
                    break;
                }
                if have + n as u64 > total {
                    drop(file);
                    fs::remove_file(&part)?;
                    return Err(DownloadError::Network("the server sent more than the model's size".into()));
                }
                file.write_all(&buf[..n])?;
                have += n as u64;
                progress(have, total);
            }
            file.sync_all()?;
            if have < total {
                return Err(DownloadError::Network(format!("the download stopped at {have} of {total} bytes")));
            }
        }

        let got = sha256_file(&part)?;
        if !got.eq_ignore_ascii_case(self.spec.sha256) {
            fs::remove_file(&part)?;
            return Err(DownloadError::Mismatch { got });
        }
        fs::rename(&part, self.path())?;
        progress(total, total);
        Ok(())
    }
}

/// The real network: ureq over rustls, following redirects (the Hub
/// redirects to its CDN).
pub struct HttpFetcher {
    agent: ureq::Agent,
}

impl HttpFetcher {
    pub fn new() -> Self {
        let config = ureq::Agent::config_builder()
            .timeout_connect(Some(std::time::Duration::from_secs(30)))
            .build();
        HttpFetcher { agent: config.into() }
    }
}

impl Default for HttpFetcher {
    fn default() -> Self {
        Self::new()
    }
}

impl Fetcher for HttpFetcher {
    fn get(&self, url: &str, from: u64) -> Result<FetchResponse, String> {
        let mut request = self.agent.get(url);
        if from > 0 {
            request = request.header("Range", format!("bytes={from}-"));
        }
        match request.call() {
            Ok(response) => {
                let status = response.status().as_u16();
                Ok(FetchResponse { status, body: Box::new(response.into_body().into_reader()) })
            }
            Err(ureq::Error::StatusCode(code)) => Ok(FetchResponse { status: code, body: Box::new(std::io::empty()) }),
            Err(e) => Err(e.to_string()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;
    use std::io::Cursor;

    const CONTENT: &[u8] = b"the quick brown fox jumps over the lazy dog, a tiny stand-in for a model";

    fn spec(sha: &'static str) -> ModelSpec {
        ModelSpec {
            name: "test",
            file_name: "model.bin",
            url: "https://example.test/model.bin",
            sha256: sha,
            bytes: CONTENT.len() as u64,
        }
    }

    fn content_sha() -> &'static str {
        Box::leak(hex(&Sha256::digest(CONTENT)).into_boxed_str())
    }

    /// Serves CONTENT, honouring ranges unless told not to; can stop early or fail.
    struct Fake {
        honour_ranges: bool,
        stop_after: Option<usize>,
        status: Option<u16>,
        body: Option<Vec<u8>>,
        calls: RefCell<Vec<u64>>,
    }

    impl Fake {
        fn new() -> Self {
            Fake { honour_ranges: true, stop_after: None, status: None, body: None, calls: RefCell::new(Vec::new()) }
        }
    }

    impl Fetcher for Fake {
        fn get(&self, url: &str, from: u64) -> Result<FetchResponse, String> {
            assert_eq!(url, "https://example.test/model.bin");
            self.calls.borrow_mut().push(from);
            if let Some(status) = self.status {
                return Ok(FetchResponse { status, body: Box::new(std::io::empty()) });
            }
            let all = self.body.clone().unwrap_or_else(|| CONTENT.to_vec());
            let (status, mut bytes) = if from > 0 && self.honour_ranges {
                (206, all[from as usize..].to_vec())
            } else {
                (200, all)
            };
            if let Some(n) = self.stop_after {
                bytes.truncate(n);
            }
            Ok(FetchResponse { status, body: Box::new(Cursor::new(bytes)) })
        }
    }

    fn store() -> (tempfile::TempDir, ModelStore) {
        let dir = tempfile::tempdir().unwrap();
        let store = ModelStore::new(dir.path().join("models"), spec(content_sha()));
        (dir, store)
    }

    #[test]
    fn the_pinned_model_is_the_official_base_model() {
        assert!(BASE_MODEL.url.starts_with("https://huggingface.co/ggerganov/whisper.cpp/resolve/"));
        assert!(BASE_MODEL.url.ends_with("/ggml-base.bin"));
        // A revision, not a branch: the file cannot change under the hash.
        let revision = BASE_MODEL.url.split('/').nth(6).unwrap();
        assert_eq!(revision.len(), 40);
        assert!(revision.bytes().all(|b| b.is_ascii_hexdigit()));
        assert_eq!(BASE_MODEL.sha256.len(), 64);
        assert!(BASE_MODEL.sha256.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')));
        assert_eq!(BASE_MODEL.bytes, 147_951_465);
    }

    #[test]
    fn sha256_matches_a_known_vector() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("abc");
        fs::write(&path, b"abc").unwrap();
        assert_eq!(
            sha256_file(&path).unwrap(),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
        assert!(verify_sha256(&path, "BA7816BF8F01CFEA414140DE5DAE2223B00361A396177A9CB410FF61F20015AD").unwrap());
        assert!(!verify_sha256(&path, BASE_MODEL.sha256).unwrap());
    }

    #[test]
    fn nothing_is_there_until_downloaded_then_it_is_ready_and_removable() {
        let (_d, store) = store();
        assert_eq!(store.status().state, ModelState::Absent);
        assert!(store.ready_path().is_none());
        let fake = Fake::new();
        let mut seen = Vec::new();
        store.download(&fake, &mut |done, total| seen.push((done, total)), &AtomicBool::new(false)).unwrap();
        let status = store.status();
        assert_eq!(status.state, ModelState::Ready);
        assert_eq!(status.bytes_done, CONTENT.len() as u64);
        assert_eq!(fs::read(store.path()).unwrap(), CONTENT);
        assert_eq!(seen.last(), Some(&(CONTENT.len() as u64, CONTENT.len() as u64)));
        assert_eq!(*fake.calls.borrow(), vec![0]);

        // Downloading again is a no-op.
        store.download(&fake, &mut |_, _| {}, &AtomicBool::new(false)).unwrap();
        assert_eq!(fake.calls.borrow().len(), 1);

        store.remove().unwrap();
        assert_eq!(store.status().state, ModelState::Absent);
        store.remove().unwrap();
    }

    #[test]
    fn a_stopped_download_resumes_from_where_it_was() {
        let (_d, store) = store();
        let mut first = Fake::new();
        first.stop_after = Some(20);
        let err = store.download(&first, &mut |_, _| {}, &AtomicBool::new(false)).unwrap_err();
        assert!(matches!(err, DownloadError::Network(_)));
        let status = store.status();
        assert_eq!(status.state, ModelState::Partial);
        assert_eq!(status.bytes_done, 20);

        let second = Fake::new();
        store.download(&second, &mut |_, _| {}, &AtomicBool::new(false)).unwrap();
        assert_eq!(*second.calls.borrow(), vec![20]);
        assert_eq!(fs::read(store.path()).unwrap(), CONTENT);
    }

    #[test]
    fn a_server_that_ignores_the_range_restarts_the_file() {
        let (_d, store) = store();
        let mut first = Fake::new();
        first.stop_after = Some(10);
        let _ = store.download(&first, &mut |_, _| {}, &AtomicBool::new(false));
        let mut second = Fake::new();
        second.honour_ranges = false;
        store.download(&second, &mut |_, _| {}, &AtomicBool::new(false)).unwrap();
        assert_eq!(fs::read(store.path()).unwrap(), CONTENT);
    }

    #[test]
    fn a_file_that_does_not_hash_right_is_deleted_and_never_used() {
        let (_d, store) = store();
        let mut fake = Fake::new();
        let mut tampered = CONTENT.to_vec();
        tampered[3] ^= 0xff;
        fake.body = Some(tampered);
        let err = store.download(&fake, &mut |_, _| {}, &AtomicBool::new(false)).unwrap_err();
        assert!(matches!(err, DownloadError::Mismatch { .. }));
        assert_eq!(store.status().state, ModelState::Absent);
        assert!(!store.path().exists());
    }

    #[test]
    fn an_http_error_or_a_cancel_keeps_nothing_new() {
        let (_d, store) = store();
        let mut fake = Fake::new();
        fake.status = Some(404);
        let err = store.download(&fake, &mut |_, _| {}, &AtomicBool::new(false)).unwrap_err();
        assert_eq!(err, DownloadError::Network("HTTP 404".into()));
        assert_eq!(store.status().state, ModelState::Absent);

        let cancelled = store.download(&Fake::new(), &mut |_, _| {}, &AtomicBool::new(true)).unwrap_err();
        assert_eq!(cancelled, DownloadError::Cancelled);
        assert_ne!(store.status().state, ModelState::Ready);
    }

    #[test]
    fn a_partial_file_longer_than_the_model_starts_over() {
        let (_d, store) = store();
        fs::create_dir_all(store.path().parent().unwrap()).unwrap();
        fs::write(store.part_path(), vec![0u8; CONTENT.len() + 5]).unwrap();
        let fake = Fake::new();
        store.download(&fake, &mut |_, _| {}, &AtomicBool::new(false)).unwrap();
        assert_eq!(*fake.calls.borrow(), vec![0]);
        assert_eq!(store.status().state, ModelState::Ready);
    }

    #[test]
    fn a_complete_partial_file_is_verified_without_fetching() {
        let (_d, store) = store();
        fs::create_dir_all(store.path().parent().unwrap()).unwrap();
        fs::write(store.part_path(), CONTENT).unwrap();
        let fake = Fake::new();
        store.download(&fake, &mut |_, _| {}, &AtomicBool::new(false)).unwrap();
        assert!(fake.calls.borrow().is_empty());
        assert_eq!(store.status().state, ModelState::Ready);
    }
}
