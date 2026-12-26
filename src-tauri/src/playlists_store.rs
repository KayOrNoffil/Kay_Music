//! JSON persistence for user playlists (P3).
//!
//! Same durability rules as the library store: one document inside the Tauri
//! app-data dir, written atomically (tmp file + fsync + rename), corrupted
//! files reported instead of destroyed. Field names are camelCase via serde
//! so the TypeScript model mirrors this document 1:1.

use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaylistEntry {
    pub entry_id: String,
    pub track_id: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredPlaylist {
    pub id: String,
    pub name: String,
    pub description: Option<String>,
    pub entries: Vec<PlaylistEntry>,
    pub created_at_ms: u64,
    pub updated_at_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaylistsDocument {
    pub schema_version: u32,
    pub playlists: Vec<StoredPlaylist>,
}

pub const PLAYLISTS_SCHEMA_VERSION: u32 = 1;
const FILE_NAME: &str = "playlists.json";
const TEMP_NAME: &str = "playlists.json.tmp";

#[derive(Debug)]
pub enum PlaylistsStoreError {
    Io(String),
    Corrupted { path: String, error: String },
    UnsupportedSchema { path: String, version: u32 },
}

impl std::fmt::Display for PlaylistsStoreError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            PlaylistsStoreError::Io(error) => write!(f, "playlists io error: {error}"),
            PlaylistsStoreError::Corrupted { path, error } => {
                write!(f, "corrupted playlists file {path}: {error}")
            }
            PlaylistsStoreError::UnsupportedSchema { path, version } => write!(
                f,
                "unsupported playlists schema version {version} in {path}"
            ),
        }
    }
}

/// Rich load result that keeps "missing", "empty" and "corrupted" distinct.
#[derive(Debug, Clone, PartialEq)]
pub enum PlaylistsLoadOutcome {
    Loaded(PlaylistsDocument),
    Missing(PlaylistsDocument),
    Corrupted { path: String, error: String },
    Unreadable(String),
}

/// Serializes all mutations of one playlists document file on disk.
pub struct PlaylistsStore {
    root: PathBuf,
    gate: Mutex<()>,
}

impl PlaylistsStore {
    pub fn new(root: PathBuf) -> Self {
        Self {
            root,
            gate: Mutex::new(()),
        }
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    pub fn with_lock<T>(&self, work: impl FnOnce() -> Result<T, String>) -> Result<T, String> {
        let _guard = self
            .gate
            .lock()
            .map_err(|_| "playlists store mutex is poisoned".to_string())?;
        work()
    }

    pub fn with_locked_dir<T>(
        &self,
        work: impl FnOnce(&Path) -> Result<T, String>,
    ) -> Result<T, String> {
        self.with_lock(|| work(&self.root))
    }
}

pub fn playlists_file_path(app_data_dir: &Path) -> PathBuf {
    app_data_dir.join(FILE_NAME)
}

pub fn empty_document() -> PlaylistsDocument {
    PlaylistsDocument {
        schema_version: PLAYLISTS_SCHEMA_VERSION,
        playlists: Vec::new(),
    }
}

pub fn load_outcome(app_data_dir: &Path) -> PlaylistsLoadOutcome {
    let path = playlists_file_path(app_data_dir);
    let raw = match fs::read(&path) {
        Ok(raw) => raw,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return PlaylistsLoadOutcome::Missing(empty_document());
        }
        Err(error) => return PlaylistsLoadOutcome::Unreadable(error.to_string()),
    };
    match serde_json::from_slice::<PlaylistsDocument>(&raw) {
        Err(error) => PlaylistsLoadOutcome::Corrupted {
            path: path.to_string_lossy().to_string(),
            error: error.to_string(),
        },
        Ok(document) if document.schema_version != PLAYLISTS_SCHEMA_VERSION => {
            PlaylistsLoadOutcome::Corrupted {
                path: path.to_string_lossy().to_string(),
                error: format!(
                    "unsupported playlists schema version {}",
                    document.schema_version
                ),
            }
        }
        Ok(document) => PlaylistsLoadOutcome::Loaded(document),
    }
}

pub fn load(app_data_dir: &Path) -> Result<PlaylistsDocument, PlaylistsStoreError> {
    match load_outcome(app_data_dir) {
        PlaylistsLoadOutcome::Loaded(document) | PlaylistsLoadOutcome::Missing(document) => {
            Ok(document)
        }
        PlaylistsLoadOutcome::Corrupted { path, error } => {
            Err(PlaylistsStoreError::Corrupted { path, error })
        }
        PlaylistsLoadOutcome::Unreadable(error) => Err(PlaylistsStoreError::Io(error)),
    }
}

/// Copy the raw playlists file to a verified backup before an explicit reset.
/// Returns None when there is no file yet. The backup is only reported after
/// a byte-for-byte read-back check succeeds.
pub fn backup_corrupted(app_data_dir: &Path) -> Result<Option<PathBuf>, PlaylistsStoreError> {
    let target = playlists_file_path(app_data_dir);
    let raw = match fs::read(&target) {
        Ok(raw) => raw,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(PlaylistsStoreError::Io(error.to_string())),
    };
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_millis())
        .unwrap_or(0);
    let mut attempt = 0_u32;
    let (backup, mut file) = loop {
        let name = if attempt == 0 {
            format!("playlists.corrupt-{stamp}.json")
        } else {
            format!("playlists.corrupt-{stamp}-{attempt}.json")
        };
        let candidate = app_data_dir.join(name);
        match fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&candidate)
        {
            Ok(file) => break (candidate, file),
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
                attempt = attempt.saturating_add(1);
                if attempt > 100 {
                    return Err(PlaylistsStoreError::Io(
                        "could not allocate backup file name".to_string(),
                    ));
                }
            }
            Err(error) => return Err(PlaylistsStoreError::Io(error.to_string())),
        }
    };
    let write_result = (|| -> std::io::Result<()> {
        file.write_all(&raw)?;
        file.sync_all()?;
        Ok(())
    })();
    drop(file);
    if let Err(error) = write_result {
        let _ = fs::remove_file(&backup);
        return Err(PlaylistsStoreError::Io(error.to_string()));
    }
    let verify = fs::read(&backup).map_err(|error| PlaylistsStoreError::Io(error.to_string()))?;
    if verify != raw {
        let _ = fs::remove_file(&backup);
        return Err(PlaylistsStoreError::Io(
            "backup verification failed".to_string(),
        ));
    }
    Ok(Some(backup))
}

pub fn save(app_data_dir: &Path, document: &PlaylistsDocument) -> Result<(), PlaylistsStoreError> {
    if let Err(error) = fs::create_dir_all(app_data_dir) {
        return Err(PlaylistsStoreError::Io(error.to_string()));
    }
    let payload = serde_json::to_vec_pretty(document)
        .map_err(|error| PlaylistsStoreError::Io(error.to_string()))?;
    let temp = app_data_dir.join(TEMP_NAME);
    let target = playlists_file_path(app_data_dir);
    let write_result = (|| -> std::io::Result<()> {
        let mut file = fs::File::create(&temp)?;
        file.write_all(&payload)?;
        file.sync_all()?;
        drop(file);
        fs::rename(&temp, &target)?;
        Ok(())
    })();
    if write_result.is_err() {
        let _ = fs::remove_file(&temp);
    }
    write_result.map_err(|error| PlaylistsStoreError::Io(error.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("{name}-{}", std::process::id()));
        fs::remove_dir_all(&dir).ok();
        fs::create_dir_all(&dir).expect("mkdir");
        dir
    }

    fn sample() -> PlaylistsDocument {
        PlaylistsDocument {
            schema_version: PLAYLISTS_SCHEMA_VERSION,
            playlists: vec![StoredPlaylist {
                id: "pl-1".into(),
                name: "Evening".into(),
                description: Some("Chill".into()),
                entries: vec![PlaylistEntry {
                    entry_id: "e-1".into(),
                    track_id: "track-a".into(),
                }],
                created_at_ms: 1,
                updated_at_ms: 2,
            }],
        }
    }

    #[test]
    fn round_trip_save_and_load() {
        let dir = temp_dir("kay-pl-rt");
        let document = sample();
        save(&dir, &document).expect("save");
        let loaded = load(&dir).expect("load");
        assert_eq!(loaded, document);
        assert!(!dir.join(TEMP_NAME).exists());
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn missing_file_is_empty_document() {
        let dir = temp_dir("kay-pl-missing");
        let loaded = load(&dir).expect("load");
        assert!(loaded.playlists.is_empty());
        assert_eq!(loaded.schema_version, PLAYLISTS_SCHEMA_VERSION);
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn corrupted_file_is_reported_and_not_destroyed() {
        let dir = temp_dir("kay-pl-corrupt");
        fs::write(dir.join(FILE_NAME), b"{ nope").expect("write junk");
        let error = load(&dir).expect_err("must fail");
        assert!(matches!(error, PlaylistsStoreError::Corrupted { .. }));
        assert_eq!(fs::read(dir.join(FILE_NAME)).expect("read back"), b"{ nope");
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn failed_save_keeps_previous_document() {
        let dir = temp_dir("kay-pl-failsave");
        let document = sample();
        save(&dir, &document).expect("first save");
        fs::create_dir_all(dir.join(TEMP_NAME)).expect("block temp");
        assert!(save(&dir, &document).is_err());
        let loaded = load(&dir).expect("previous data intact");
        assert_eq!(loaded, document);
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn load_outcome_distinguishes_missing_empty_and_corrupted() {
        let dir = temp_dir("kay-pl-outcome");
        // Missing file: missing, not a mysterious empty success.
        assert!(matches!(
            load_outcome(&dir),
            PlaylistsLoadOutcome::Missing(ref doc) if doc.playlists.is_empty()
        ));
        // Valid empty file: loaded empty.
        save(&dir, &empty_document()).expect("save empty");
        assert!(matches!(
            load_outcome(&dir),
            PlaylistsLoadOutcome::Loaded(ref doc) if doc.playlists.is_empty()
        ));
        // Corrupted JSON: detected and raw bytes preserved.
        fs::write(dir.join(FILE_NAME), b"{ broken json").expect("write corrupt");
        assert!(matches!(
            load_outcome(&dir),
            PlaylistsLoadOutcome::Corrupted { .. }
        ));
        assert_eq!(
            fs::read(dir.join(FILE_NAME)).expect("raw preserved"),
            b"{ broken json"
        );
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn unsupported_schema_is_rejected_without_modifying_file() {
        let dir = temp_dir("kay-pl-schema");
        let raw = br#"{"schemaVersion":99,"playlists":[]}"#;
        fs::write(dir.join(FILE_NAME), raw).expect("write future schema");
        let error = load(&dir).expect_err("future schema must not load");
        assert!(matches!(error, PlaylistsStoreError::Corrupted { .. }));
        assert_eq!(fs::read(dir.join(FILE_NAME)).expect("raw preserved"), raw);
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn invalid_shape_and_missing_fields_are_corruption() {
        let dir = temp_dir("kay-pl-shape");
        let cases: [&[u8]; 3] = [
            br#"{"schemaVersion":1,"playlists":"junk"}"#,
            br#"{"schemaVersion":1}"#,
            br#"{"schemaVersion":1,"playlists":[{"id":"p","name":"n"}]}"#,
        ];
        for (index, raw) in cases.into_iter().enumerate() {
            fs::write(dir.join(FILE_NAME), raw).expect("write invalid target");
            let outcome = load_outcome(&dir);
            assert!(
                matches!(outcome, PlaylistsLoadOutcome::Corrupted { .. }),
                "invalid shape {index} must be corruption"
            );
            assert_eq!(fs::read(dir.join(FILE_NAME)).expect("raw preserved"), raw);
        }
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn backup_corrupted_verifies_copy_before_explicit_reset() {
        let dir = temp_dir("kay-pl-backup");
        let raw = b"{ not json but recoverable";
        fs::write(dir.join(FILE_NAME), raw).expect("write corrupt");
        let backup = backup_corrupted(&dir)
            .expect("backup succeeds")
            .expect("backup path exists");
        assert_eq!(fs::read(&backup).expect("backup bytes"), raw);
        assert_eq!(
            fs::read(dir.join(FILE_NAME)).expect("original still there"),
            raw
        );
        // Explicit reset writes a fresh empty document only after backup.
        save(&dir, &empty_document()).expect("reset save");
        let loaded = load(&dir).expect("fresh document loads");
        assert!(loaded.playlists.is_empty());
        assert_eq!(fs::read(&backup).expect("backup still intact"), raw);
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn store_lock_serializes_concurrent_writers() {
        use std::sync::{Arc, Barrier};
        let dir = temp_dir("kay-pl-lock");
        let store = Arc::new(PlaylistsStore::new(dir.clone()));
        let barrier = Arc::new(Barrier::new(2));
        let mut handles = Vec::new();
        for index in 0..2 {
            let store = Arc::clone(&store);
            let barrier = Arc::clone(&barrier);
            handles.push(std::thread::spawn(move || {
                barrier.wait();
                store
                    .with_locked_dir(|dir| {
                        let mut document = load(dir).map_err(|e| e.to_string())?;
                        document.playlists.push(StoredPlaylist {
                            id: format!("pl-{index}"),
                            name: format!("List {index}"),
                            description: None,
                            entries: Vec::new(),
                            created_at_ms: 1,
                            updated_at_ms: 1,
                        });
                        std::thread::sleep(std::time::Duration::from_millis(30));
                        save(dir, &document).map_err(|e| e.to_string())
                    })
                    .expect("write under lock");
                index
            }));
        }
        for handle in handles {
            handle.join().expect("thread");
        }
        let final_doc = load(&dir).expect("load final");
        assert_eq!(final_doc.playlists.len(), 2);
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn legacy_playlist_without_description_loads_with_none() {
        let dir = temp_dir("kay-pl-legacy");
        let raw = br#"{"schemaVersion":1,"playlists":[{"id":"pl-1","name":"Old","entries":[],"createdAtMs":1,"updatedAtMs":2}]}"#;
        fs::write(dir.join(FILE_NAME), raw).expect("write legacy");
        let outcome = load_outcome(&dir);
        match outcome {
            PlaylistsLoadOutcome::Loaded(doc) => {
                assert_eq!(doc.playlists.len(), 1);
                assert_eq!(doc.playlists[0].description, None);
            }
            other => panic!("expected loaded, got {other:?}"),
        }
        fs::remove_dir_all(&dir).ok();
    }
}
