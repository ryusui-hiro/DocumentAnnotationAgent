//! Single opt-in, unencrypted notebook copy. All paths are fixed by the app.
//! Never log document content or return platform errors containing paths.

use serde::Serialize;
use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{Manager, WebviewWindow};

const MAX_BYTES: usize = 48 * 1024 * 1024;
const MAX_HEADER: usize = 160;
const MAGIC: &str = "astra-recovery/1";

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum RecoveryError {
    Conflict,
    Damaged,
    Forbidden,
    Missing,
    TooLarge,
    Unavailable,
}

impl From<io::Error> for RecoveryError {
    fn from(_: io::Error) -> Self {
        Self::Unavailable
    }
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CopyInfo {
    version: String,
    saved_at_ms: u64,
    bytes: u64,
    damaged: bool,
}

struct Store {
    dir: PathBuf,
}

fn now() -> Duration {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
}

// Version identity is used only for optimistic concurrency, never as a credential.
fn nonce() -> String {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    format!(
        "{:x}-{:x}-{:x}",
        now().as_nanos(),
        std::process::id(),
        NEXT.fetch_add(1, Ordering::Relaxed)
    )
}

// CRC detects accidental damage to both the header and content. It is not a signature.
fn header(id: &str, saved: u64, content: &[u8]) -> (String, CopyInfo) {
    let prefix = format!("{} {} {} {} ", MAGIC, id, saved, content.len());
    let mut crc = crc32fast::Hasher::new();
    crc.update(prefix.as_bytes());
    crc.update(content);
    let fingerprint = crc.finalize();
    let info = CopyInfo {
        version: format!("{}-{:08x}", id, fingerprint),
        saved_at_ms: saved,
        bytes: content.len() as u64,
        damaged: false,
    };
    (format!("{}{:08x}\n", prefix, fingerprint), info)
}

fn decode(bytes: &[u8]) -> Option<CopyInfo> {
    let offset = bytes.iter().take(MAX_HEADER).position(|&b| b == b'\n')? + 1;
    let mut fields = std::str::from_utf8(&bytes[..offset]).ok()?.split(' ');
    if fields.next()? != MAGIC {
        return None;
    }
    let id = fields.next()?;
    let mut parts = id.split('-');
    for _ in 0..3 {
        let field = parts.next()?;
        if field.is_empty() || !field.bytes().all(|b| b.is_ascii_hexdigit()) {
            return None;
        }
    }
    let saved = fields.next()?.parse::<u64>().ok()?;
    let content = &bytes[offset..];
    if parts.next().is_some()
        || saved > (1 << 53) - 1
        || content.len() > MAX_BYTES
        || std::str::from_utf8(content).is_err()
    {
        return None;
    }
    let (expected, info) = header(id, saved, content);
    (expected.as_bytes() == &bytes[..offset]).then_some(info)
}

#[cfg(windows)]
fn reject_reparse(meta: &fs::Metadata) -> Result<(), RecoveryError> {
    use std::os::windows::fs::MetadataExt;
    if meta.file_attributes() & 0x400 != 0 {
        // FILE_ATTRIBUTE_REPARSE_POINT
        return Err(RecoveryError::Unavailable);
    }
    Ok(())
}

fn checked(path: &Path, directory: bool) -> Result<Option<fs::Metadata>, RecoveryError> {
    let meta = match fs::symlink_metadata(path) {
        Ok(meta) => meta,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e.into()),
    };
    if (directory && !meta.is_dir()) || (!directory && !meta.is_file()) {
        return Err(RecoveryError::Unavailable);
    }
    #[cfg(windows)]
    reject_reparse(&meta)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if (!directory && meta.nlink() != 1) || (directory && meta.mode() & 0o077 != 0) {
            return Err(RecoveryError::Unavailable);
        }
    }
    Ok(Some(meta))
}

// The private directory and OS lock are the boundary for cooperating processes.
fn open_regular(path: &Path, create_lock: bool) -> Result<Option<File>, RecoveryError> {
    let mut options = OpenOptions::new();
    options.read(true).write(create_lock);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.custom_flags(0x0020_0000); // FILE_FLAG_OPEN_REPARSE_POINT
    }
    let file = if create_lock {
        // Create exclusively so even a racing link never creates a file elsewhere.
        match options.create_new(true).open(path) {
            Ok(lock) => lock,
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {
                checked(path, false)?.ok_or(RecoveryError::Unavailable)?;
                options.create_new(false).open(path)?
            }
            Err(error) => return Err(error.into()),
        }
    } else {
        if checked(path, false)?.is_none() {
            return Ok(None);
        }
        options.open(path)?
    };
    let opened = file.metadata()?;
    if !opened.is_file() {
        return Err(RecoveryError::Unavailable);
    }
    #[cfg(windows)]
    reject_reparse(&opened)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        let current = checked(path, false)?.ok_or(RecoveryError::Unavailable)?;
        if (opened.dev(), opened.ino()) != (current.dev(), current.ino())
            || opened.mode() & 0o077 != 0
        {
            return Err(RecoveryError::Unavailable);
        }
    }
    Ok(Some(file))
}

impl Store {
    fn slot(&self) -> PathBuf {
        self.dir.join("notebook.recovery")
    }
    fn temp(&self) -> PathBuf {
        self.dir.join("notebook.tmp")
    }

    fn lock(&self) -> Result<File, RecoveryError> {
        self.lock_for(Duration::from_secs(3))
    }

    fn lock_for(&self, timeout: Duration) -> Result<File, RecoveryError> {
        if checked(&self.dir, true)?.is_none() {
            let mut options = fs::DirBuilder::new();
            #[cfg(unix)]
            {
                use std::os::unix::fs::DirBuilderExt;
                options.mode(0o700);
            }
            options.recursive(true).create(&self.dir)?;
            checked(&self.dir, true)?.ok_or(RecoveryError::Unavailable)?;
        }
        let lock = open_regular(&self.dir.join("lock"), true)?.ok_or(RecoveryError::Unavailable)?;
        let started = Instant::now();
        loop {
            match lock.try_lock() {
                Ok(()) => break,
                Err(fs::TryLockError::WouldBlock) if started.elapsed() < timeout => {
                    std::thread::sleep(Duration::from_millis(20))
                }
                Err(_) => return Err(RecoveryError::Unavailable),
            }
        }
        // A stale temporary file must not make a good recovery copy unreadable.
        // Creation remains exclusive; discard also requires the debris to be gone.
        if matches!(checked(&self.temp(), false), Ok(Some(_))) {
            let _ = fs::remove_file(self.temp());
        }
        Ok(lock)
    }

    // The same check is used for status, read and compare-and-replace. File handles
    // are closed here before any subsequent replacement or deletion on Windows.
    fn current(&self) -> Result<Option<(CopyInfo, Vec<u8>)>, RecoveryError> {
        let Some(file) = open_regular(&self.slot(), false)? else {
            return Ok(None);
        };
        let size = file.metadata()?.len();
        if size > (MAX_BYTES + MAX_HEADER) as u64 {
            return Err(RecoveryError::TooLarge);
        }
        let mut bytes = Vec::with_capacity(size as usize + 1);
        file.take(size + 1).read_to_end(&mut bytes)?;
        if bytes.len() as u64 != size {
            return Err(RecoveryError::Unavailable);
        }
        let info = decode(&bytes).unwrap_or_else(|| CopyInfo {
            version: format!("damaged-{:x}-{:08x}", size, crc32fast::hash(&bytes)),
            saved_at_ms: 0,
            bytes: size,
            damaged: true,
        });
        Ok(Some((info, bytes)))
    }

    fn status(&self) -> Result<Option<CopyInfo>, RecoveryError> {
        // Merely opening the application must not create a recovery folder.
        if checked(&self.dir, true)?.is_none() {
            return Ok(None);
        }
        let _lock = self.lock()?;
        Ok(self.current()?.map(|(info, _)| info))
    }

    fn read(&self, version: &str) -> Result<String, RecoveryError> {
        let _lock = self.lock()?;
        let (info, mut bytes) = self.current()?.ok_or(RecoveryError::Missing)?;
        if info.version != version {
            return Err(RecoveryError::Conflict);
        }
        if info.damaged {
            return Err(RecoveryError::Damaged);
        }
        bytes.drain(..bytes.len() - info.bytes as usize);
        String::from_utf8(bytes).map_err(|_| RecoveryError::Damaged)
    }

    fn expect(&self, expected: Option<&str>) -> Result<(), RecoveryError> {
        if self.current()?.map(|(info, _)| info.version).as_deref() != expected {
            return Err(RecoveryError::Conflict);
        }
        Ok(())
    }

    fn save(&self, expected: Option<&str>, content: &str) -> Result<CopyInfo, RecoveryError> {
        if content.len() > MAX_BYTES {
            return Err(RecoveryError::TooLarge);
        }
        let _lock = self.lock()?;
        self.expect(expected)?;
        let (prefix, info) = header(&nonce(), now().as_millis() as u64, content.as_bytes());
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut file = options.open(self.temp())?;
        let written = file
            .write_all(prefix.as_bytes())
            .and_then(|()| file.write_all(content.as_bytes()))
            .and_then(|()| file.sync_all());
        drop(file);
        if let Err(error) = written.and_then(|()| replace(&self.temp(), &self.slot())) {
            let _ = fs::remove_file(self.temp());
            return Err(error.into());
        }
        sync_directory(&self.dir);
        Ok(info)
    }

    fn discard(&self, version: &str) -> Result<(), RecoveryError> {
        let _lock = self.lock()?;
        self.expect(Some(version))?;
        if checked(&self.temp(), false)?.is_some() {
            fs::remove_file(self.temp())?;
        }
        fs::remove_file(self.slot())?;
        sync_directory(&self.dir);
        Ok(())
    }
}

/// `rename` replaces the target on both platforms. Windows scanners can hold
/// the file briefly, so only those errors are retried.
fn replace(from: &Path, to: &Path) -> io::Result<()> {
    let mut attempt = 0_u32;
    loop {
        match fs::rename(from, to) {
            Err(error)
                if cfg!(windows)
                    && attempt < 5
                    && matches!(error.raw_os_error(), Some(5 | 32 | 33)) =>
            {
                attempt += 1;
                std::thread::sleep(Duration::from_millis(40) * attempt);
            }
            result => return result,
        }
    }
}

/// Best effort: the change is already visible, so failure must not report it
/// as not saved.
fn sync_directory(dir: &Path) {
    #[cfg(unix)]
    let _ = File::open(dir).and_then(|directory| directory.sync_all());
    #[cfg(not(unix))]
    let _ = dir;
}

fn permitted(label: &str, scheme: &str, host: Option<&str>, port: Option<u16>) -> bool {
    label == "main"
        && (matches!(
            (scheme, host, port),
            ("tauri", Some("localhost"), None) | ("http" | "https", Some("tauri.localhost"), None)
        ) || (cfg!(debug_assertions)
            && scheme == "http"
            && host == Some("127.0.0.1")
            && port == Some(5173)))
}

async fn run<T: Send + 'static>(
    window: WebviewWindow,
    task: impl FnOnce(Store) -> Result<T, RecoveryError> + Send + 'static,
) -> Result<T, RecoveryError> {
    let url = window.url().map_err(|_| RecoveryError::Forbidden)?;
    if !permitted(window.label(), url.scheme(), url.host_str(), url.port()) {
        return Err(RecoveryError::Forbidden);
    }
    let base = window
        .app_handle()
        .path()
        .app_local_data_dir()
        .map_err(|_| RecoveryError::Unavailable)?;
    tauri::async_runtime::spawn_blocking(move || {
        // Do not follow a redirected application directory into an unrelated folder.
        match fs::symlink_metadata(&base) {
            Ok(meta) if !meta.is_dir() => return Err(RecoveryError::Unavailable),
            #[cfg(windows)]
            Ok(meta) => reject_reparse(&meta)?,
            #[cfg(not(windows))]
            Ok(_) => {}
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(error) => return Err(error.into()),
        }
        task(Store {
            dir: base.join("recovery"),
        })
    })
    .await
    .map_err(|_| RecoveryError::Unavailable)?
}

#[tauri::command]
pub async fn recovery_status(window: WebviewWindow) -> Result<Option<CopyInfo>, RecoveryError> {
    run(window, |store| store.status()).await
}

#[tauri::command]
pub async fn recovery_read(
    window: WebviewWindow,
    version: String,
) -> Result<String, RecoveryError> {
    run(window, move |store| store.read(&version)).await
}

#[tauri::command]
pub async fn recovery_save(
    window: WebviewWindow,
    expected: Option<String>,
    content: String,
) -> Result<CopyInfo, RecoveryError> {
    run(window, move |store| {
        store.save(expected.as_deref(), &content)
    })
    .await
}

#[tauri::command]
pub async fn recovery_discard(window: WebviewWindow, version: String) -> Result<(), RecoveryError> {
    run(window, move |store| store.discard(&version)).await
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Fixture(Store);

    impl Fixture {
        fn new() -> Self {
            Self(Store {
                dir: std::env::temp_dir().join(format!("astra-recovery-{}", nonce())),
            })
        }
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0.dir);
        }
    }

    #[test]
    fn saves_replaces_and_reads_unicode() {
        let fixture = Fixture::new();
        let store = &fixture.0;
        assert_eq!(store.status(), Ok(None));
        assert!(!store.dir.exists());
        let first = store.save(None, "一つ目\n").unwrap();
        let second = store.save(Some(&first.version), "二つ目\n").unwrap();
        assert_ne!(first.version, second.version);
        assert_eq!(store.status(), Ok(Some(second.clone())));
        assert_eq!(store.read(&second.version).unwrap(), "二つ目\n");
        assert_eq!(store.read(&first.version), Err(RecoveryError::Conflict));
    }

    #[test]
    fn an_existing_copy_needs_its_exact_version() {
        let fixture = Fixture::new();
        let store = &fixture.0;
        let kept = store.save(None, "keep").unwrap();
        assert_eq!(store.save(None, "other"), Err(RecoveryError::Conflict));
        assert_eq!(store.discard("stale"), Err(RecoveryError::Conflict));
        assert_eq!(store.read(&kept.version).unwrap(), "keep");
    }

    #[test]
    fn a_late_save_cannot_undo_discard() {
        let fixture = Fixture::new();
        let store = &fixture.0;
        let copy = store.save(None, "old").unwrap();
        store.discard(&copy.version).unwrap();
        assert_eq!(
            store.save(Some(&copy.version), "late"),
            Err(RecoveryError::Conflict)
        );
        assert_eq!(store.status(), Ok(None));
    }

    #[test]
    fn a_damaged_copy_cannot_be_silently_overwritten() {
        let fixture = Fixture::new();
        let store = &fixture.0;
        store.save(None, "complete").unwrap();
        let bytes = fs::read(store.slot()).unwrap();
        fs::write(store.slot(), &bytes[..bytes.len() - 1]).unwrap();
        let damaged = store.status().unwrap().unwrap();
        assert!(damaged.damaged);
        assert_eq!(store.read(&damaged.version), Err(RecoveryError::Damaged));
        assert_eq!(store.save(None, "new"), Err(RecoveryError::Conflict));
        store.discard(&damaged.version).unwrap();
        assert_eq!(store.status(), Ok(None));
    }

    #[test]
    fn an_abandoned_temp_file_is_removed() {
        let fixture = Fixture::new();
        let store = &fixture.0;
        let copy = store.save(None, "good").unwrap();
        fs::write(store.temp(), "partial").unwrap();
        assert_eq!(store.read(&copy.version).unwrap(), "good");
        assert!(!store.temp().exists());
    }

    #[test]
    fn a_failed_save_keeps_the_previous_copy() {
        let fixture = Fixture::new();
        let store = &fixture.0;
        let copy = store.save(None, "good").unwrap();
        fs::create_dir(store.temp()).unwrap();
        assert_eq!(
            store.save(Some(&copy.version), "new"),
            Err(RecoveryError::Unavailable)
        );
        assert_eq!(store.read(&copy.version).unwrap(), "good");
        fs::remove_dir(store.temp()).unwrap();
        assert_eq!(store.read(&copy.version).unwrap(), "good");
    }

    #[test]
    fn only_one_concurrent_writer_wins() {
        let fixture = Fixture::new();
        let store = &fixture.0;
        let base = store.save(None, "base").unwrap();
        let wins = std::thread::scope(|scope| {
            let writers: Vec<_> = (0..8)
                .map(|i| {
                    let version = &base.version;
                    scope.spawn(move || store.save(Some(version), &i.to_string()).is_ok())
                })
                .collect();
            writers
                .into_iter()
                .map(|writer| writer.join().unwrap())
                .filter(|won| *won)
                .count()
        });
        assert_eq!(wins, 1);
    }

    #[test]
    fn oversized_content_is_rejected() {
        let fixture = Fixture::new();
        let content = "x".repeat(MAX_BYTES + 1);
        assert_eq!(fixture.0.save(None, &content), Err(RecoveryError::TooLarge));
        assert_eq!(fixture.0.status(), Ok(None));
    }

    #[test]
    fn wire_contract_is_camel_case_with_compact_errors() {
        use tauri::ipc::{InvokeResponseBody, IpcResponse};
        fn encoded(value: impl IpcResponse) -> String {
            match value.body().unwrap() {
                InvokeResponseBody::Json(value) => value,
                _ => panic!("expected JSON"),
            }
        }
        let info = CopyInfo {
            version: "v".into(),
            saved_at_ms: 123,
            bytes: 7,
            damaged: false,
        };
        assert_eq!(
            encoded(info),
            r#"{"version":"v","savedAtMs":123,"bytes":7,"damaged":false}"#
        );
        assert_eq!(encoded(RecoveryError::TooLarge), r#""too_large""#);
        assert_eq!(encoded(RecoveryError::Conflict), r#""conflict""#);
        assert_eq!(encoded(RecoveryError::Unavailable), r#""unavailable""#);
    }

    #[test]
    fn only_the_local_main_window_is_allowed() {
        assert!(permitted("main", "tauri", Some("localhost"), None));
        assert!(permitted("main", "http", Some("tauri.localhost"), None));
        assert!(!permitted("secondary", "tauri", Some("localhost"), None));
        assert!(!permitted("main", "https", Some("example.org"), None));
        assert!(!permitted(
            "main",
            "http",
            Some("tauri.localhost"),
            Some(9999)
        ));
        assert_eq!(
            permitted("main", "http", Some("127.0.0.1"), Some(5173)),
            cfg!(debug_assertions)
        );
    }

    #[test]
    fn same_size_corruption_does_not_match_a_previous_confirmation() {
        let fixture = Fixture::new();
        let store = &fixture.0;
        let original = store.save(None, "abc").unwrap();
        let mut bytes = fs::read(store.slot()).unwrap();
        *bytes.last_mut().unwrap() = b'd';
        fs::write(store.slot(), &bytes).unwrap();
        let first = store.status().unwrap().unwrap();
        assert!(first.damaged);
        assert_eq!(
            store.save(Some(&original.version), "replace"),
            Err(RecoveryError::Conflict)
        );
        *bytes.last_mut().unwrap() = b'e';
        fs::write(store.slot(), &bytes).unwrap();
        assert_eq!(store.discard(&first.version), Err(RecoveryError::Conflict));
        let changed = store.status().unwrap().unwrap();
        assert!(changed.damaged);
        // Passing a damaged version is reserved for an explicitly confirmed replacement.
        let repaired = store.save(Some(&changed.version), "new").unwrap();
        assert_eq!(store.read(&repaired.version).unwrap(), "new");
    }

    #[test]
    fn valid_checksum_cannot_disguise_non_utf8_or_unbounded_data() {
        let raw = [0xf0, 0xff];
        let (prefix, _) = header(&nonce(), 123, &raw);
        assert!(decode(&[prefix.as_bytes(), &raw].concat()).is_none());
        let fixture = Fixture::new();
        let store = &fixture.0;
        let base = store.save(None, "small").unwrap();
        let len = (MAX_HEADER + MAX_BYTES + 1) as u64;
        OpenOptions::new()
            .write(true)
            .open(store.slot())
            .unwrap()
            .set_len(len)
            .unwrap();
        assert_eq!(store.status(), Err(RecoveryError::TooLarge));
        assert_eq!(store.read(&base.version), Err(RecoveryError::TooLarge));
        assert_eq!(store.discard(&base.version), Err(RecoveryError::TooLarge));
        assert_eq!(store.save(None, "never"), Err(RecoveryError::TooLarge));
        assert_eq!(fs::metadata(store.slot()).unwrap().len(), len);
    }

    #[test]
    fn held_lock_times_out_without_erasing_any_copy() {
        let fixture = Fixture::new();
        let store = &fixture.0;
        let kept = store.save(None, "keep").unwrap();
        let lock = store.lock().unwrap();
        assert!(matches!(
            store.lock_for(Duration::ZERO),
            Err(RecoveryError::Unavailable)
        ));
        drop(lock);
        assert_eq!(store.read(&kept.version).unwrap(), "keep");
    }

    #[test]
    fn multibyte_limit_is_in_bytes() {
        let fixture = Fixture::new();
        let content = "あ".repeat(MAX_BYTES / 3);
        let copy = fixture.0.save(None, &content).unwrap();
        assert_eq!(copy.bytes, MAX_BYTES as u64);
        assert!(fixture.0.read(&copy.version).unwrap() == content);
    }

    #[cfg(unix)]
    #[test]
    fn permissions_and_links_do_not_expose_content() {
        use std::os::unix::fs::{symlink, MetadataExt};
        let kept = Fixture::new();
        let version = kept.0.save(None, "keep").unwrap();
        for path in [&kept.0.dir, &kept.0.slot(), &kept.0.dir.join("lock")] {
            assert_eq!(fs::metadata(path).unwrap().mode() & 0o077, 0);
        }
        let linked = Fixture::new();
        symlink(&kept.0.dir, &linked.0.dir).unwrap();
        assert_eq!(linked.0.status(), Err(RecoveryError::Unavailable));
        for name in ["lock", "notebook.recovery", "notebook.tmp"] {
            let other = Fixture::new();
            drop(other.0.lock().unwrap());
            let path = other.0.dir.join(name);
            if name == "lock" {
                fs::remove_file(&path).unwrap();
            }
            symlink(kept.0.slot(), path).unwrap();
            assert_eq!(
                other.0.save(None, "overwrite"),
                Err(RecoveryError::Unavailable)
            );
        }
        assert_eq!(kept.0.read(&version.version).unwrap(), "keep");
    }

    #[test]
    fn discard_and_replace_cannot_both_commit() {
        let fixture = Fixture::new();
        let store = &fixture.0;
        let base = store.save(None, "base").unwrap();
        std::thread::scope(|scope| {
            let writer = scope.spawn(|| store.save(Some(&base.version), "next"));
            let delete = store.discard(&base.version);
            match (writer.join().unwrap(), delete) {
                (Ok(next), Err(RecoveryError::Conflict)) => {
                    assert_eq!(store.read(&next.version).unwrap(), "next")
                }
                (Err(RecoveryError::Conflict), Ok(())) => assert_eq!(store.status(), Ok(None)),
                other => panic!("unexpected race result: {other:?}"),
            }
        })
    }

    #[test]
    fn independent_processes_cannot_both_commit() {
        const CHILD: &str = "ASTRA_TEMPORARY_TEST_SLOT";
        if let Ok(token) = std::env::var(CHILD) {
            assert!(
                token.starts_with("astra-recovery-")
                    && token.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
            );
            let store = Store {
                dir: std::env::temp_dir().join(token),
            };
            let expected = std::env::var("ASTRA_TEST_EXPECTED").unwrap();
            match store.save(Some(&expected), "writer") {
                Ok(_) => println!("WON_THE_SLOT"),
                Err(RecoveryError::Conflict) => println!("LOST_THE_SLOT"),
                other => panic!("unexpected child result: {other:?}"),
            }
            return;
        }
        let fixture = Fixture::new();
        let base = fixture.0.save(None, "base").unwrap();
        let mut children = Vec::new();
        for _ in 0..5 {
            let process = std::process::Command::new(std::env::current_exe().unwrap())
                .args([
                    "--exact",
                    "recovery::tests::independent_processes_cannot_both_commit",
                    "--nocapture",
                ])
                .stdout(std::process::Stdio::piped())
                .env(CHILD, fixture.0.dir.file_name().unwrap())
                .env("ASTRA_TEST_EXPECTED", &base.version)
                .spawn()
                .unwrap();
            children.push(process);
        }
        let mut wins = 0;
        for child in children {
            let output = child.wait_with_output().unwrap();
            assert!(output.status.success());
            let out = String::from_utf8(output.stdout).unwrap();
            if out.contains("WON_THE_SLOT") {
                wins += 1;
            } else {
                assert!(out.contains("LOST_THE_SLOT"));
            }
        }
        assert_eq!(wins, 1);
        let winner = fixture.0.status().unwrap().unwrap();
        assert_eq!(fixture.0.read(&winner.version).unwrap(), "writer");
    }
}
