//! JSON persistence for the P1 local music library.
//!
//! The whole library lives in one document inside the Tauri app-data dir,
//! written atomically (write to `library.json.tmp`, fsync, rename over the
//! previous file) so a crash or a full disk can never destroy the previous
//! library. A corrupted document is reported, never overwritten: the caller
//! decides what to do, and the raw file stays on disk untouched.

use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::thread;
use std::time::Duration;

use serde::{Deserialize, Serialize};

use crate::library_scan::DiscoveredFile;

/// One user-added music folder.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct LibraryFolder {
    pub path: String,
    pub added_at_ms: u64,
}

/// A library entry as persisted. Metadata is optional: durations are unknown
/// until a track has actually been played, and tags are not read yet (P1).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct StoredTrack {
    pub id: String,
    pub path: String,
    pub size_bytes: u64,
    pub extension: String,
    /// Folder this track was imported from (rescan bookkeeping).
    pub source_folder: String,
    pub added_at_ms: u64,
    #[serde(default)]
    pub duration_ms: Option<u64>,
    // ---- P4.3: raw tag fields (resolution happens in the UI layer) ----
    // serde defaults keep pre-P4 library.json files loading unchanged, and
    // unknown fields in old/new files are ignored (no data loss either way).
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub artist: Option<String>,
    #[serde(default)]
    pub album: Option<String>,
    #[serde(default, rename = "albumArtist")]
    pub album_artist: Option<String>,
    #[serde(default)]
    pub track_number: Option<u32>,
    #[serde(default)]
    pub disc_number: Option<u32>,
    #[serde(default)]
    pub year: Option<u32>,
    #[serde(default)]
    pub genre: Option<String>,
    /// Key into the artwork cache (a file name, never the image bytes).
    #[serde(default, rename = "artworkKey")]
    pub artwork_key: Option<String>,
}

impl StoredTrack {
    /// Fill metadata fields that are still empty; never overwrite existing
    /// values with None (an absent tag is not authoritative absence).
    pub fn apply_tags(&mut self, tags: crate::metadata_reader::FileTags) {
        if self.title.is_none() {
            self.title = tags.title;
        }
        if self.artist.is_none() {
            self.artist = tags.artist;
        }
        if self.album.is_none() {
            self.album = tags.album;
        }
        if self.album_artist.is_none() {
            self.album_artist = tags.album_artist;
        }
        if self.track_number.is_none() {
            self.track_number = tags.track_number;
        }
        if self.disc_number.is_none() {
            self.disc_number = tags.disc_number;
        }
        if self.year.is_none() {
            self.year = tags.year;
        }
        if self.genre.is_none() {
            self.genre = tags.genre;
        }
        if self.duration_ms.is_none() {
            self.duration_ms = tags.duration_ms;
        }
    }

    /// Explicit re-read (user action): replace tag fields with fresh values.
    /// Artwork is handled by `apply_reread_outcome` because absence of a
    /// picture is authoritative only on a successful read.
    pub fn replace_tags(&mut self, tags: crate::metadata_reader::FileTags) {
        self.title = tags.title;
        self.artist = tags.artist;
        self.album = tags.album;
        self.album_artist = tags.album_artist;
        self.track_number = tags.track_number;
        self.disc_number = tags.disc_number;
        self.year = tags.year;
        self.genre = tags.genre;
        if tags.duration_ms.is_some() {
            self.duration_ms = tags.duration_ms;
        }
    }
}

/// Apply an explicit REREAD result to one track:
/// - `Err(read_error)`: temporary/read failure — leave old tags AND old
///   artwork_key untouched;
/// - `Ok((tags, Some(picture)))`: replace tags, store new artwork and replace
///   artwork_key (if storing fails, keep previous artwork_key);
/// - `Ok((tags, None))`: replace tags and clear artwork_key because the file
///   was read successfully and definitively has no embedded cover.
pub fn apply_reread_outcome(
    track: &mut StoredTrack,
    outcome: Result<
        (
            crate::metadata_reader::FileTags,
            Option<crate::metadata_reader::ExtractedPicture>,
        ),
        String,
    >,
    artwork_cache_dir: &Path,
) -> Result<(), String> {
    let (tags, picture) = outcome?;
    track.replace_tags(tags);
    match picture {
        Some((data, extension)) => {
            let key = crate::metadata_reader::store_artwork(artwork_cache_dir, &data, &extension)?;
            track.artwork_key = Some(key);
        }
        None => {
            track.artwork_key = None;
        }
    }
    Ok(())
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct LibraryDocument {
    pub schema_version: u32,
    pub folders: Vec<LibraryFolder>,
    pub tracks: Vec<StoredTrack>,
}

pub const LIBRARY_SCHEMA_VERSION: u32 = 1;
const FILE_NAME: &str = "library.json";
const TEMP_NAME: &str = "library.json.tmp";

/// A failed save reports where it failed. The stage never contains a path or
/// user data, so it is safe to show in the UI and to write to a diagnostic
/// log. `os_code` is the original OS error number (for example Windows error
/// 5 or 32) and is kept separately from the localized OS message.
#[derive(Debug)]
pub enum LibraryStoreError {
    Io {
        stage: &'static str,
        os_code: Option<i32>,
        message: String,
    },
    Corrupted { path: String, error: String },
    UnsupportedSchema { path: String, version: u32 },
}

impl std::fmt::Display for LibraryStoreError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            LibraryStoreError::Io {
                stage,
                os_code,
                message,
            } => {
                write!(f, "library io error at {stage}")?;
                if let Some(code) = os_code {
                    write!(f, " (os error {code})")?;
                }
                write!(f, ": {message}")
            }
            LibraryStoreError::Corrupted { path, error } => {
                write!(f, "corrupted library file {path}: {error}")
            }
            LibraryStoreError::UnsupportedSchema { path, version } => {
                write!(f, "unsupported library schema version {version} in {path}")
            }
        }
    }
}

const STAGE_LOAD_READ: &str = "load.read";
const STAGE_SAVE_DIRECTORY: &str = "save.create_directory";
const STAGE_SAVE_SERIALIZE: &str = "save.serialize";
const STAGE_SAVE_CREATE_TEMP: &str = "save.create_temp";
const STAGE_SAVE_WRITE_TEMP: &str = "save.write_temp";
const STAGE_SAVE_SYNC_TEMP: &str = "save.sync_temp";
const STAGE_SAVE_REPLACE: &str = "save.replace";

/// A small, fixed number of attempts. Never wait indefinitely on a file lock.
const SAVE_REPLACE_ATTEMPTS: u32 = 3;
const SAVE_REPLACE_BACKOFF_MS: u64 = 20;

fn io_failure(stage: &'static str, error: std::io::Error) -> LibraryStoreError {
    LibraryStoreError::Io {
        stage,
        os_code: error.raw_os_error(),
        message: error.to_string(),
    }
}

/// A bounded replace retry handles only errors that can be caused by another
/// process holding the destination for a moment. Windows access-denied (5) at
/// the replace step is included because scanners and open viewers can cause
/// it transiently; it is still reported unchanged after the bounded attempts.
/// Other errors are returned immediately.
fn is_temporary_replace_lock(error: &std::io::Error) -> bool {
    match error.raw_os_error() {
        Some(5) | Some(32) | Some(33) if cfg!(target_os = "windows") => true,
        Some(16) if cfg!(target_family = "unix") => true,
        _ => false,
    }
}

/// Run the replace step with a strict bound. The original error from the last
/// attempt is returned unchanged.
fn replace_with_retry(mut replace: impl FnMut() -> std::io::Result<()>) -> std::io::Result<()> {
    let mut attempt = 0;
    loop {
        match replace() {
            Ok(()) => return Ok(()),
            Err(error) => {
                attempt += 1;
                if attempt >= SAVE_REPLACE_ATTEMPTS || !is_temporary_replace_lock(&error) {
                    return Err(error);
                }
                thread::sleep(Duration::from_millis(
                    SAVE_REPLACE_BACKOFF_MS * u64::from(attempt),
                ));
            }
        }
    }
}

/// Serializes all read-modify-write operations of one library file on disk.
pub struct LibraryStore {
    root: PathBuf,
    gate: Mutex<()>,
}

impl LibraryStore {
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
            .map_err(|_| "library store mutex is poisoned".to_string())?;
        work()
    }

    pub fn with_locked_dir<T>(
        &self,
        work: impl FnOnce(&Path) -> Result<T, String>,
    ) -> Result<T, String> {
        self.with_lock(|| work(&self.root))
    }
}

pub fn library_file_path(app_data_dir: &Path) -> PathBuf {
    app_data_dir.join(FILE_NAME)
}

/// Load the persisted library. A missing file is an empty library; a
/// corrupted file is an error and the raw bytes are left untouched.
pub fn load(app_data_dir: &Path) -> Result<LibraryDocument, LibraryStoreError> {
    let path = library_file_path(app_data_dir);
    let raw = match fs::read(&path) {
        Ok(raw) => raw,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return Ok(LibraryDocument {
                schema_version: LIBRARY_SCHEMA_VERSION,
                folders: Vec::new(),
                tracks: Vec::new(),
            });
        }
        Err(error) => return Err(io_failure(STAGE_LOAD_READ, error)),
    };
    let document = serde_json::from_slice::<LibraryDocument>(&raw).map_err(|error| {
        LibraryStoreError::Corrupted {
            path: path.to_string_lossy().to_string(),
            error: error.to_string(),
        }
    })?;
    if document.schema_version != LIBRARY_SCHEMA_VERSION {
        return Err(LibraryStoreError::UnsupportedSchema {
            path: path.to_string_lossy().to_string(),
            version: document.schema_version,
        });
    }
    Ok(document)
}

fn write_payload(file: &mut impl Write, payload: &[u8]) -> std::io::Result<()> {
    file.write_all(payload)
}

/// Save the library atomically. On any failure before a successful replace,
/// the previous document is still intact because only the temp file receives
/// partial data. The destination is never deleted first and the temp file is
/// removed on failure without hiding the original error.
pub fn save(app_data_dir: &Path, document: &LibraryDocument) -> Result<(), LibraryStoreError> {
    fs::create_dir_all(app_data_dir)
        .map_err(|error| io_failure(STAGE_SAVE_DIRECTORY, error))?;
    let payload = serde_json::to_vec_pretty(document).map_err(|error| {
        LibraryStoreError::Io {
            stage: STAGE_SAVE_SERIALIZE,
            os_code: None,
            message: error.to_string(),
        }
    })?;
    let temp = app_data_dir.join(TEMP_NAME);
    let target = library_file_path(app_data_dir);
    let write_result = (|| -> Result<(), LibraryStoreError> {
        let mut file = fs::File::create(&temp)
            .map_err(|error| io_failure(STAGE_SAVE_CREATE_TEMP, error))?;
        write_payload(&mut file, &payload)
            .map_err(|error| io_failure(STAGE_SAVE_WRITE_TEMP, error))?;
        file.sync_all()
            .map_err(|error| io_failure(STAGE_SAVE_SYNC_TEMP, error))?;
        drop(file);
        replace_with_retry(|| fs::rename(&temp, &target))
            .map_err(|error| io_failure(STAGE_SAVE_REPLACE, error))?;
        Ok(())
    })();
    // Never leave a half-written temp file behind. A cleanup failure must not
    // replace the real reason the save failed.
    if write_result.is_err() {
        let _ = fs::remove_file(&temp);
    }
    write_result
}

/// Convert a scan result into library updates: new files, refreshed entries
/// and tracks whose files disappeared. Pure function, fully unit-testable.
#[derive(Debug, Default, PartialEq)]
pub struct ScanMerge {
    pub added: Vec<StoredTrack>,
    pub updated: Vec<StoredTrack>,
    pub removed: Vec<StoredTrack>,
}

pub fn merge_scan(
    document: &LibraryDocument,
    folder_path: &str,
    files: &mut [DiscoveredFile],
    now_ms: u64,
    artwork_cache_dir: &Path,
) -> ScanMerge {
    let mut merge = ScanMerge::default();
    let existing_by_path: std::collections::HashMap<&str, usize> = document
        .tracks
        .iter()
        .enumerate()
        .map(|(index, track)| (track.path.as_str(), index))
        .collect();
    let mut seen_paths: std::collections::HashSet<String> = std::collections::HashSet::new();

    for file in files {
        // Duplicate protection: the walker may surface the same path twice
        // (e.g. overlapping imported folders or symlinks).
        if !seen_paths.insert(file.path.clone()) {
            continue;
        }
        match existing_by_path.get(file.path.as_str()) {
            Some(&index) => {
                // QA-011: RESCAN refreshes existing entries fill-only:
                // - fills empty metadata fields from freshly read tags;
                // - never overwrites existing non-empty tags (manual/REREAD
                //   corrections survive);
                // - fills a missing artwork_key from newly read embedded cover;
                // - preserves stable trackId/path/duration/artwork when present.
                let mut track = document.tracks[index].clone();
                let before = track.clone();
                if track.size_bytes != file.size_bytes || track.extension != file.extension {
                    track.size_bytes = file.size_bytes;
                    track.extension = file.extension.clone();
                }
                track.apply_tags(file.tags.take().unwrap_or_default());
                if track.artwork_key.is_none()
                    && let Some((artwork, extension)) = file.artwork.take()
                {
                    if let Ok(key) = crate::metadata_reader::store_artwork(
                        artwork_cache_dir,
                        &artwork,
                        &extension,
                    ) {
                        track.artwork_key = Some(key);
                    }
                }
                if track != before {
                    merge.updated.push(track);
                }
            }
            None => {
                let mut track = StoredTrack {
                    id: crate::library_scan::stable_track_id(&file.path),
                    path: file.path.clone(),
                    size_bytes: file.size_bytes,
                    extension: file.extension.clone(),
                    source_folder: folder_path.to_string(),
                    added_at_ms: now_ms,
                    duration_ms: None,
                    title: None,
                    artist: None,
                    album: None,
                    album_artist: None,
                    track_number: None,
                    disc_number: None,
                    year: None,
                    genre: None,
                    artwork_key: None,
                };
                track.apply_tags(file.tags.take().unwrap_or_default());
                if let Some((artwork, extension)) = file.artwork.take() {
                    // Artwork failure is non-fatal: the track still imports.
                    if let Ok(key) = crate::metadata_reader::store_artwork(
                        artwork_cache_dir,
                        &artwork,
                        &extension,
                    ) {
                        track.artwork_key = Some(key);
                    }
                }
                merge.added.push(track);
            }
        }
    }

    // Tracks imported from this folder whose files vanished.
    for track in &document.tracks {
        if track.source_folder == folder_path && !seen_paths.contains(&track.path) {
            merge.removed.push(track.clone());
        }
    }
    merge
}

/// Remove one imported folder and every track imported from it.
/// Pure function: returns a new document (or the same instance when the
/// folder is not part of the library).
pub fn without_folder(document: &LibraryDocument, folder_path: &str) -> LibraryDocument {
    let had_folder = document
        .folders
        .iter()
        .any(|folder| folder.path == folder_path);
    let tracks_before = document.tracks.len();
    let tracks: Vec<StoredTrack> = document
        .tracks
        .iter()
        .filter(|track| track.source_folder != folder_path)
        .cloned()
        .collect();
    if !had_folder && tracks.len() == tracks_before {
        return document.clone();
    }
    LibraryDocument {
        schema_version: document.schema_version,
        folders: document
            .folders
            .iter()
            .filter(|folder| folder.path != folder_path)
            .cloned()
            .collect(),
        tracks,
    }
}

/// Self-heal for libraries written by the pre-hotfix import: tracks carry
/// `source_folder`, but the folders list may be missing those entries.
/// Returns the same instance when nothing needs repairing.
pub fn with_folders_from_tracks(document: &LibraryDocument) -> LibraryDocument {
    let known: std::collections::HashSet<&str> = document
        .folders
        .iter()
        .map(|folder| folder.path.as_str())
        .collect();
    let missing: Vec<String> = {
        let mut seen: std::collections::HashSet<&str> = std::collections::HashSet::new();
        let mut list = Vec::new();
        for track in &document.tracks {
            if !known.contains(track.source_folder.as_str())
                && seen.insert(track.source_folder.as_str())
            {
                list.push(track.source_folder.clone());
            }
        }
        list.sort();
        list
    };
    if missing.is_empty() {
        return document.clone();
    }
    let earliest_for = |folder: &str| -> u64 {
        document
            .tracks
            .iter()
            .filter(|track| track.source_folder == folder)
            .map(|track| track.added_at_ms)
            .min()
            .unwrap_or(0)
    };
    let mut folders = document.folders.clone();
    folders.extend(missing.iter().map(|path| LibraryFolder {
        path: path.clone(),
        added_at_ms: earliest_for(path),
    }));
    folders.sort_by(|a, b| a.path.cmp(&b.path));
    LibraryDocument {
        schema_version: document.schema_version,
        folders,
        tracks: document.tracks.clone(),
    }
}

/// Update only the duration of one track. Returns `None` when the document
/// would not change (unknown path, zero duration, or same value), so callers
/// can skip a write. Pure: the input document is never mutated.
pub fn set_track_duration(
    document: &LibraryDocument,
    track_path: &str,
    duration_ms: u64,
) -> Option<LibraryDocument> {
    if duration_ms == 0 {
        return None;
    }
    let index = document
        .tracks
        .iter()
        .position(|track| track.path == track_path)?;
    if document.tracks[index].duration_ms == Some(duration_ms) {
        return None;
    }
    let mut tracks = document.tracks.clone();
    tracks[index].duration_ms = Some(duration_ms);
    Some(LibraryDocument {
        schema_version: document.schema_version,
        folders: document.folders.clone(),
        tracks,
    })
}

/// Apply a merge to a document. Pure function: returns a new document.
pub fn apply_merge(document: &LibraryDocument, merge: &ScanMerge) -> LibraryDocument {
    let removed_ids: std::collections::HashSet<&str> = merge
        .removed
        .iter()
        .map(|track| track.id.as_str())
        .collect();
    let updated_by_id: std::collections::HashMap<&str, &StoredTrack> = merge
        .updated
        .iter()
        .map(|track| (track.id.as_str(), track))
        .collect();
    let mut tracks: Vec<StoredTrack> = document
        .tracks
        .iter()
        .filter(|track| !removed_ids.contains(track.id.as_str()))
        .map(|track| {
            updated_by_id
                .get(track.id.as_str())
                .cloned()
                .cloned()
                .unwrap_or_else(|| track.clone())
        })
        .collect();
    tracks.extend(merge.added.iter().cloned());
    LibraryDocument {
        schema_version: document.schema_version,
        folders: document.folders.clone(),
        tracks,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    pub(crate) fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("{name}-{}", std::process::id()));
        fs::remove_dir_all(&dir).ok();
        fs::create_dir_all(&dir).expect("mkdir");
        dir
    }

    pub(crate) fn sample_track(path: &str) -> StoredTrack {
        StoredTrack {
            id: crate::library_scan::stable_track_id(path),
            path: path.to_string(),
            size_bytes: 10,
            extension: "mp3".into(),
            source_folder: "/music".into(),
            added_at_ms: 1,
            duration_ms: None,
            title: None,
            artist: None,
            album: None,
            album_artist: None,
            track_number: None,
            disc_number: None,
            year: None,
            genre: None,
            artwork_key: None,
        }
    }

    #[test]
    fn round_trip_save_and_load() {
        let dir = temp_dir("kay-lib-rt");
        let document = LibraryDocument {
            schema_version: LIBRARY_SCHEMA_VERSION,
            folders: vec![LibraryFolder {
                path: "/music".into(),
                added_at_ms: 7,
            }],
            tracks: vec![sample_track("/music/one.mp3")],
        };
        save(&dir, &document).expect("save");
        let loaded = load(&dir).expect("load");
        assert_eq!(loaded, document);
        // Temp file must not survive a successful save.
        assert!(!dir.join(TEMP_NAME).exists());
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn load_missing_file_is_empty_library() {
        let dir = temp_dir("kay-lib-missing");
        let loaded = load(&dir).expect("load");
        assert!(loaded.tracks.is_empty());
        assert!(loaded.folders.is_empty());
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn corrupted_file_is_reported_and_not_destroyed() {
        let dir = temp_dir("kay-lib-corrupt");
        fs::write(dir.join(FILE_NAME), b"{ this is not json").expect("write junk");
        let error = load(&dir).expect_err("must fail");
        assert!(matches!(error, LibraryStoreError::Corrupted { .. }));
        // The raw file is untouched by the failed load.
        assert_eq!(
            fs::read(dir.join(FILE_NAME)).expect("read back"),
            b"{ this is not json"
        );
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn failed_save_keeps_previous_document() {
        let dir = temp_dir("kay-lib-failsave");
        let document = LibraryDocument {
            schema_version: LIBRARY_SCHEMA_VERSION,
            folders: Vec::new(),
            tracks: vec![sample_track("/music/one.mp3")],
        };
        save(&dir, &document).expect("first save");
        // Make the target unreplaceable: a directory at the temp path breaks
        // File::create, simulating an io failure mid-save.
        fs::create_dir_all(dir.join(TEMP_NAME)).expect("block temp");
        let error = save(&dir, &document).unwrap_err();
        assert!(matches!(
            error,
            LibraryStoreError::Io {
                stage: STAGE_SAVE_CREATE_TEMP,
                ..
            }
        ));
        let loaded = load(&dir).expect("previous data intact");
        assert_eq!(loaded.tracks.len(), 1);
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn write_failure_reports_write_stage() {
        struct FailingWriter;
        impl Write for FailingWriter {
            fn write(&mut self, _buffer: &[u8]) -> std::io::Result<usize> {
                Err(std::io::Error::from_raw_os_error(28))
            }

            fn flush(&mut self) -> std::io::Result<()> {
                Ok(())
            }
        }

        let error = write_payload(&mut FailingWriter, b"payload").unwrap_err();
        let library_error = io_failure(STAGE_SAVE_WRITE_TEMP, error);
        match library_error {
            LibraryStoreError::Io {
                stage, os_code, ..
            } => {
                assert_eq!(stage, STAGE_SAVE_WRITE_TEMP);
                assert_eq!(os_code, Some(28));
            }
            other => panic!("unexpected error: {other:?}"),
        }
    }

    #[test]
    fn resave_replaces_document_and_cleans_temp() {
        let dir = temp_dir("kay-lib-resave");
        let first = LibraryDocument {
            schema_version: LIBRARY_SCHEMA_VERSION,
            folders: Vec::new(),
            tracks: vec![sample_track("/music/one.mp3")],
        };
        let mut second = first.clone();
        second.tracks.push(sample_track("/music/two.mp3"));
        save(&dir, &first).expect("first save");
        save(&dir, &second).expect("resave");
        assert_eq!(load(&dir).expect("load"), second);
        assert!(!dir.join(TEMP_NAME).exists());
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn replace_failure_reports_stage_and_cleans_temp() {
        let dir = temp_dir("kay-lib-replace-fail");
        fs::create_dir_all(dir.join(FILE_NAME)).expect("block target");
        let document = LibraryDocument {
            schema_version: LIBRARY_SCHEMA_VERSION,
            folders: Vec::new(),
            tracks: vec![sample_track("/music/one.mp3")],
        };
        let error = save(&dir, &document).unwrap_err();
        match error {
            LibraryStoreError::Io {
                stage, os_code, ..
            } => {
                assert_eq!(stage, STAGE_SAVE_REPLACE);
                assert!(os_code.is_some());
            }
            other => panic!("unexpected error: {other:?}"),
        }
        assert!(!dir.join(TEMP_NAME).exists());
        assert!(dir.join(FILE_NAME).is_dir());
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn retry_is_bounded_for_known_lock_errors() {
        let code = if cfg!(target_os = "windows") {
            32
        } else if cfg!(target_family = "unix") {
            16
        } else {
            return;
        };
        let mut calls = 0;
        let error = replace_with_retry(|| {
            calls += 1;
            Err(std::io::Error::from_raw_os_error(code))
        })
        .unwrap_err();
        assert_eq!(calls, SAVE_REPLACE_ATTEMPTS);
        assert_eq!(error.raw_os_error(), Some(code));
    }

    #[test]
    fn retry_succeeds_after_a_transient_lock() {
        let code = if cfg!(target_os = "windows") {
            32
        } else if cfg!(target_family = "unix") {
            16
        } else {
            return;
        };
        let mut calls = 0;
        replace_with_retry(|| {
            calls += 1;
            if calls < 2 {
                Err(std::io::Error::from_raw_os_error(code))
            } else {
                Ok(())
            }
        })
        .expect("second attempt should succeed");
        assert_eq!(calls, 2);
    }

    #[cfg(windows)]
    #[test]
    fn retry_is_bounded_for_windows_access_denied() {
        let mut calls = 0;
        let error = replace_with_retry(|| {
            calls += 1;
            Err(std::io::Error::from_raw_os_error(5))
        })
        .unwrap_err();
        assert_eq!(calls, SAVE_REPLACE_ATTEMPTS);
        assert_eq!(error.raw_os_error(), Some(5));
    }

    #[test]
    fn retry_does_not_repeat_unsuitable_errors() {
        let mut calls = 0;
        let error = replace_with_retry(|| {
            calls += 1;
            Err(std::io::Error::new(
                std::io::ErrorKind::NotFound,
                "missing parent",
            ))
        })
        .unwrap_err();
        assert_eq!(calls, 1);
        assert_eq!(error.kind(), std::io::ErrorKind::NotFound);
    }

    #[test]
    fn save_error_display_names_stage_and_os_code() {
        let error = LibraryStoreError::Io {
            stage: STAGE_SAVE_REPLACE,
            os_code: Some(5),
            message: "access denied".to_string(),
        };
        let text = error.to_string();
        assert!(text.contains(STAGE_SAVE_REPLACE));
        assert!(text.contains("os error 5"));
    }

    #[cfg(windows)]
    #[test]
    fn locked_destination_keeps_previous_document() {
        use std::os::windows::ffi::OsStrExt;
        use windows::core::PCWSTR;
        use windows::Win32::Foundation::CloseHandle;
        use windows::Win32::Storage::FileSystem::{
            CreateFileW, FILE_ATTRIBUTE_NORMAL, FILE_GENERIC_READ, FILE_SHARE_READ,
            FILE_SHARE_WRITE, OPEN_EXISTING,
        };

        let dir = temp_dir("kay-lib-locked");
        let first = LibraryDocument {
            schema_version: LIBRARY_SCHEMA_VERSION,
            folders: Vec::new(),
            tracks: vec![sample_track("/music/one.mp3")],
        };
        let mut second = first.clone();
        second.tracks.push(sample_track("/music/two.mp3"));
        save(&dir, &first).expect("first save");

        let target = dir.join(FILE_NAME);
        let wide: Vec<u16> = target
            .as_os_str()
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();
        let handle = unsafe {
            CreateFileW(
                PCWSTR(wide.as_ptr()),
                FILE_GENERIC_READ.0,
                FILE_SHARE_READ | FILE_SHARE_WRITE,
                None,
                OPEN_EXISTING,
                FILE_ATTRIBUTE_NORMAL,
                None,
            )
        }
        .expect("open with share flags that exclude delete");
        // The handle intentionally denies FILE_SHARE_DELETE, producing a real
        // sharing violation for MoveFileExW. The retry must stay bounded and
        // the original document must remain readable.
        let error = save(&dir, &second).unwrap_err();
        match error {
            LibraryStoreError::Io {
                stage, os_code, ..
            } => {
                assert_eq!(stage, STAGE_SAVE_REPLACE);
                assert!(matches!(os_code, Some(5) | Some(32)));
            }
            other => panic!("unexpected error: {other:?}"),
        }
        assert!(!dir.join(TEMP_NAME).exists());
        unsafe {
            let _ = CloseHandle(handle);
        }
        assert_eq!(load(&dir).expect("previous data intact"), first);
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn merge_scan_adds_updates_and_removes() {
        let mut document = LibraryDocument {
            schema_version: LIBRARY_SCHEMA_VERSION,
            folders: vec![LibraryFolder {
                path: "/music".into(),
                added_at_ms: 1,
            }],
            tracks: vec![
                sample_track("/music/kept.mp3"),
                sample_track("/music/gone.mp3"),
            ],
        };
        document.tracks[0].size_bytes = 10;
        let mut files = vec![
            DiscoveredFile {
                path: "/music/kept.mp3".into(),
                size_bytes: 20, // changed size -> update
                extension: "mp3".into(),
                tags: None,
                artwork: None,
            },
            DiscoveredFile {
                path: "/music/new.flac".into(),
                size_bytes: 30,
                extension: "flac".into(),
                tags: None,
                artwork: None,
            },
        ];
        let cache_dir = temp_dir("kay-lib-merge-cache");
        let merge = merge_scan(&document, "/music", &mut files, 99, &cache_dir);
        assert_eq!(merge.updated.len(), 1);
        assert_eq!(merge.updated[0].size_bytes, 20);
        assert_eq!(merge.added.len(), 1);
        assert_eq!(merge.added[0].path, "/music/new.flac");
        assert_eq!(merge.removed.len(), 1);
        assert_eq!(merge.removed[0].path, "/music/gone.mp3");

        let merged = apply_merge(&document, &merge);
        let paths: Vec<&str> = merged.tracks.iter().map(|t| t.path.as_str()).collect();
        assert_eq!(paths, vec!["/music/kept.mp3", "/music/new.flac"]);
        // Added tracks keep their own folder stamp and the merge timestamp.
        assert_eq!(merged.tracks[1].added_at_ms, 99);
    }

    #[test]
    fn merge_scan_ignores_duplicates_and_other_folders() {
        let mut elsewhere = sample_track("/elsewhere/one.mp3");
        elsewhere.source_folder = "/elsewhere".into();
        let document = LibraryDocument {
            schema_version: LIBRARY_SCHEMA_VERSION,
            folders: Vec::new(),
            tracks: vec![elsewhere],
        };
        let mut files = vec![DiscoveredFile {
            path: "/music/dup.mp3".into(),
            size_bytes: 5,
            extension: "mp3".into(),
            tags: None,
            artwork: None,
        }];
        // Same file listed twice -> one add only.
        let mut doubled = [files[0].clone(), files[0].clone()];
        let cache_dir = temp_dir("kay-lib-merge-cache2");
        let merge = merge_scan(&document, "/music", &mut doubled, 5, &cache_dir);
        assert_eq!(merge.added.len(), 1);
        // A track from another folder is never removed by this folder's scan.
        assert!(merge.removed.is_empty());
    }

    #[test]
    fn without_folder_removes_folder_and_its_tracks_only() {
        let mut music = sample_track("/music/one.mp3");
        music.source_folder = "/music".into();
        let mut downloads = sample_track("/dl/song.mp3");
        downloads.source_folder = "/dl".into();
        let document = LibraryDocument {
            schema_version: LIBRARY_SCHEMA_VERSION,
            folders: vec![
                LibraryFolder {
                    path: "/music".into(),
                    added_at_ms: 1,
                },
                LibraryFolder {
                    path: "/dl".into(),
                    added_at_ms: 2,
                },
            ],
            tracks: vec![music, downloads],
        };
        let cleaned = without_folder(&document, "/dl");
        assert_eq!(cleaned.folders.len(), 1);
        assert_eq!(cleaned.folders[0].path, "/music");
        assert_eq!(cleaned.tracks.len(), 1);
        assert_eq!(cleaned.tracks[0].path, "/music/one.mp3");
        // Original untouched.
        assert_eq!(document.tracks.len(), 2);
        // Unknown folder is a no-op returning the same data.
        let unchanged = without_folder(&document, "/nowhere");
        assert_eq!(unchanged, document);
    }

    #[test]
    fn with_folders_from_tracks_self_heals_orphaned_tracks() {
        let mut track = sample_track("/dl/song.mp3");
        track.source_folder = "/dl".into();
        let document = LibraryDocument {
            schema_version: LIBRARY_SCHEMA_VERSION,
            folders: vec![], // the pre-hotfix defect: tracks without folders
            tracks: vec![track],
        };
        let healed = with_folders_from_tracks(&document);
        assert_eq!(healed.folders.len(), 1);
        assert_eq!(healed.folders[0].path, "/dl");
        assert_eq!(healed.folders[0].added_at_ms, 1); // earliest track stamp
        assert_eq!(healed.tracks.len(), 1);
        // Already consistent documents pass through unchanged.
        let healed_again = with_folders_from_tracks(&healed);
        assert_eq!(healed_again, healed);
    }

    #[test]
    fn apply_merge_is_pure() {
        let document = LibraryDocument {
            schema_version: LIBRARY_SCHEMA_VERSION,
            folders: vec![],
            tracks: vec![sample_track("/music/one.mp3")],
        };
        let merge = ScanMerge {
            added: vec![sample_track("/music/two.mp3")],
            ..Default::default()
        };
        let _ = apply_merge(&document, &merge);
        // Original document untouched.
        assert_eq!(document.tracks.len(), 1);
    }
}

#[cfg(test)]
mod p4_migration_tests {
    use super::tests::{sample_track, temp_dir};
    use super::*;

    /// Pre-P4 library.json (no metadata fields) must keep loading.
    #[test]
    fn old_library_json_loads_with_safe_defaults() {
        let dir = temp_dir("kay-lib-migration");
        let legacy = r#"{
  "schema_version": 1,
  "folders": [{ "path": "/music", "added_at_ms": 7 }],
  "tracks": [
    {
      "id": "tabc",
      "path": "/music/one.mp3",
      "size_bytes": 10,
      "extension": "mp3",
      "source_folder": "/music",
      "added_at_ms": 1,
      "duration_ms": 42
    }
  ]
}"#;
        fs::write(dir.join(FILE_NAME), legacy).expect("write legacy");
        let loaded = load(&dir).expect("legacy loads");
        assert_eq!(loaded.tracks.len(), 1);
        let track = &loaded.tracks[0];
        assert_eq!(track.duration_ms, Some(42));
        assert!(track.title.is_none());
        assert!(track.artist.is_none());
        assert!(track.album.is_none());
        assert!(track.artwork_key.is_none());
        // Re-saving keeps the same shape plus defaults.
        save(&dir, &loaded).expect("resave");
        let reloaded = load(&dir).expect("reload");
        assert_eq!(reloaded, loaded);
        fs::remove_dir_all(&dir).ok();
    }

    /// Unknown extra fields in the JSON are ignored, not rejected.
    #[test]
    fn unknown_fields_are_ignored_without_data_loss() {
        let dir = temp_dir("kay-lib-unknown");
        let json = r#"{
  "schema_version": 1,
  "folders": [],
  "tracks": [
    {
      "id": "t1",
      "path": "/m/x.mp3",
      "size_bytes": 3,
      "extension": "mp3",
      "source_folder": "/m",
      "added_at_ms": 5,
      "future_field": "kept-ignored"
    }
  ]
}"#;
        fs::write(dir.join(FILE_NAME), json).expect("write");
        let loaded = load(&dir).expect("loads");
        assert_eq!(loaded.tracks[0].id, "t1");
        fs::remove_dir_all(&dir).ok();
    }

    /// apply_tags never overwrites existing values with None.
    #[test]
    fn apply_tags_fills_only_gaps() {
        let mut track = sample_track("/m/a.mp3");
        track.title = Some("Existing".into());
        track.artist = Some("Existing Artist".into());
        let tags = crate::metadata_reader::FileTags {
            title: Some("New".into()),
            artist: None,
            album: Some("Album".into()),
            ..Default::default()
        };
        track.apply_tags(tags);
        assert_eq!(track.title.as_deref(), Some("Existing")); // kept
        assert_eq!(track.artist.as_deref(), Some("Existing Artist")); // kept
        assert_eq!(track.album.as_deref(), Some("Album")); // filled
    }

    /// replace_tags (explicit user re-read) does overwrite values.
    #[test]
    fn replace_tags_overwrites() {
        let mut track = sample_track("/m/a.mp3");
        track.title = Some("Old".into());
        let tags = crate::metadata_reader::FileTags {
            title: Some("Fresh".into()),
            ..Default::default()
        };
        track.replace_tags(tags);
        assert_eq!(track.title.as_deref(), Some("Fresh"));
    }

    #[test]
    fn set_track_duration_updates_only_the_matching_track() {
        let mut first = sample_track("/music/a.mp3");
        first.duration_ms = Some(111);
        let second = sample_track("/music/b.mp3");
        let document = LibraryDocument {
            schema_version: LIBRARY_SCHEMA_VERSION,
            folders: Vec::new(),
            tracks: vec![first, second],
        };
        let updated =
            set_track_duration(&document, "/music/b.mp3", 2222).expect("duration changes");
        assert_eq!(updated.tracks[0].duration_ms, Some(111));
        assert_eq!(updated.tracks[1].duration_ms, Some(2222));
        assert_eq!(document.tracks[1].duration_ms, None, "input untouched");
        assert!(set_track_duration(&updated, "/music/b.mp3", 2222).is_none());
        assert!(set_track_duration(&updated, "/music/missing.mp3", 3333).is_none());
        assert!(set_track_duration(&updated, "/music/b.mp3", 0).is_none());
    }

    #[test]
    fn unsupported_library_schema_is_rejected_without_modifying_file() {
        let dir = temp_dir("kay-lib-schema");
        let raw = br#"{"schema_version":99,"folders":[],"tracks":[]}"#;
        fs::write(dir.join(FILE_NAME), raw).expect("write future schema");
        let error = load(&dir).expect_err("future schema must not load");
        assert!(matches!(
            error,
            LibraryStoreError::UnsupportedSchema { version: 99, .. }
        ));
        assert_eq!(fs::read(dir.join(FILE_NAME)).expect("raw preserved"), raw);
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn concurrent_mutations_are_serialized_and_preserve_both_fields() {
        use std::sync::{Arc, Barrier};
        let dir = temp_dir("kay-lib-concurrent-fields");
        let document = LibraryDocument {
            schema_version: LIBRARY_SCHEMA_VERSION,
            folders: Vec::new(),
            tracks: vec![sample_track("/music/a.mp3")],
        };
        save(&dir, &document).expect("seed");
        let store = Arc::new(LibraryStore::new(dir.clone()));
        let barrier = Arc::new(Barrier::new(2));

        // Thread 1: duration update. Thread 2: tag update. Both sleep inside
        // the critical section to widen any unprotected race window.
        let store1 = Arc::clone(&store);
        let barrier1 = Arc::clone(&barrier);
        let t1 = std::thread::spawn(move || {
            barrier1.wait();
            store1
                .with_locked_dir(|dir| {
                    let doc = load(dir).map_err(|e| e.to_string())?;
                    let updated =
                        set_track_duration(&doc, "/music/a.mp3", 1234).expect("duration changes");
                    std::thread::sleep(std::time::Duration::from_millis(40));
                    save(dir, &updated).map_err(|e| e.to_string())
                })
                .expect("duration update");
        });

        let store2 = Arc::clone(&store);
        let barrier2 = Arc::clone(&barrier);
        let t2 = std::thread::spawn(move || {
            barrier2.wait();
            store2
                .with_locked_dir(|dir| {
                    let mut doc = load(dir).map_err(|e| e.to_string())?;
                    doc.tracks[0].title = Some("Tagged".into());
                    std::thread::sleep(std::time::Duration::from_millis(10));
                    save(dir, &doc).map_err(|e| e.to_string())
                })
                .expect("tag update");
        });
        t1.join().expect("t1");
        t2.join().expect("t2");

        let final_doc = load(&dir).expect("final");
        assert_eq!(final_doc.tracks[0].duration_ms, Some(1234));
        assert_eq!(final_doc.tracks[0].title.as_deref(), Some("Tagged"));
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn concurrent_scan_and_duration_update_preserve_new_track_and_duration() {
        use crate::library_scan::DiscoveredFile;
        use std::sync::{Arc, Barrier};
        let dir = temp_dir("kay-lib-concurrent-scan");
        let document = LibraryDocument {
            schema_version: LIBRARY_SCHEMA_VERSION,
            folders: Vec::new(),
            tracks: vec![sample_track("/music/a.mp3")],
        };
        save(&dir, &document).expect("seed");
        let cache_dir = temp_dir("kay-lib-concurrent-scan-cache");
        let store = Arc::new(LibraryStore::new(dir.clone()));
        let barrier = Arc::new(Barrier::new(2));

        let store1 = Arc::clone(&store);
        let barrier1 = Arc::clone(&barrier);
        let cache1 = cache_dir.clone();
        let scan = std::thread::spawn(move || {
            barrier1.wait();
            store1
                .with_locked_dir(|dir| {
                    let doc = load(dir).map_err(|e| e.to_string())?;
                    let mut files = vec![
                        DiscoveredFile {
                            path: "/music/a.mp3".into(),
                            size_bytes: 10,
                            extension: "mp3".into(),
                            tags: None,
                            artwork: None,
                        },
                        DiscoveredFile {
                            path: "/music/new.flac".into(),
                            size_bytes: 5,
                            extension: "flac".into(),
                            tags: None,
                            artwork: None,
                        },
                    ];
                    let merge = merge_scan(&doc, "/music", &mut files, 99, &cache1);
                    assert_eq!(merge.added.len(), 1);
                    let merged = apply_merge(&doc, &merge);
                    std::thread::sleep(std::time::Duration::from_millis(30));
                    save(dir, &merged).map_err(|e| e.to_string())
                })
                .expect("scan");
        });

        let store2 = Arc::clone(&store);
        let barrier2 = Arc::clone(&barrier);
        let duration = std::thread::spawn(move || {
            barrier2.wait();
            store2
                .with_locked_dir(|dir| {
                    let doc = load(dir).map_err(|e| e.to_string())?;
                    let updated =
                        set_track_duration(&doc, "/music/a.mp3", 4321).expect("duration changes");
                    std::thread::sleep(std::time::Duration::from_millis(15));
                    save(dir, &updated).map_err(|e| e.to_string())
                })
                .expect("duration");
        });
        scan.join().expect("scan join");
        duration.join().expect("duration join");

        let final_doc = load(&dir).expect("final");
        assert_eq!(final_doc.tracks.len(), 2);
        assert!(final_doc.tracks.iter().any(|t| t.path == "/music/new.flac"));
        assert_eq!(
            final_doc
                .tracks
                .iter()
                .find(|t| t.path == "/music/a.mp3")
                .and_then(|t| t.duration_ms),
            Some(4321)
        );
        fs::remove_dir_all(&dir).ok();
        fs::remove_dir_all(&cache_dir).ok();
    }

    #[test]
    fn concurrent_rescan_and_reread_preserve_tags_artwork_and_duration() {
        use std::sync::{Arc, Barrier};
        let dir = temp_dir("kay-lib-concurrent-reread");
        let mut track = sample_track("/music/a.mp3");
        track.title = Some("Old".into());
        track.artist = Some("Artist".into());
        track.artwork_key = Some("art-1.png".into());
        let document = LibraryDocument {
            schema_version: LIBRARY_SCHEMA_VERSION,
            folders: Vec::new(),
            tracks: vec![track],
        };
        save(&dir, &document).expect("seed");
        let store = Arc::new(LibraryStore::new(dir.clone()));
        let barrier = Arc::new(Barrier::new(2));

        let store1 = Arc::clone(&store);
        let barrier1 = Arc::clone(&barrier);
        let reread = std::thread::spawn(move || {
            barrier1.wait();
            store1
                .with_locked_dir(|dir| {
                    let mut doc = load(dir).map_err(|e| e.to_string())?;
                    doc.tracks[0].title = Some("Fresh".into());
                    doc.tracks[0].artist = Some("Artist".into());
                    std::thread::sleep(std::time::Duration::from_millis(25));
                    save(dir, &doc).map_err(|e| e.to_string())
                })
                .expect("reread");
        });

        let store2 = Arc::clone(&store);
        let barrier2 = Arc::clone(&barrier);
        let duration = std::thread::spawn(move || {
            barrier2.wait();
            store2
                .with_locked_dir(|dir| {
                    let doc = load(dir).map_err(|e| e.to_string())?;
                    let updated =
                        set_track_duration(&doc, "/music/a.mp3", 7777).expect("duration changes");
                    std::thread::sleep(std::time::Duration::from_millis(5));
                    save(dir, &updated).map_err(|e| e.to_string())
                })
                .expect("duration");
        });
        reread.join().expect("reread join");
        duration.join().expect("duration join");

        let final_doc = load(&dir).expect("final");
        assert_eq!(final_doc.tracks[0].title.as_deref(), Some("Fresh"));
        assert_eq!(final_doc.tracks[0].artist.as_deref(), Some("Artist"));
        assert_eq!(
            final_doc.tracks[0].artwork_key.as_deref(),
            Some("art-1.png")
        );
        assert_eq!(final_doc.tracks[0].duration_ms, Some(7777));
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn concurrent_scans_do_not_duplicate_tracks() {
        use crate::library_scan::DiscoveredFile;
        use std::sync::{Arc, Barrier};
        let dir = temp_dir("kay-lib-concurrent-dupes");
        save(
            &dir,
            &LibraryDocument {
                schema_version: LIBRARY_SCHEMA_VERSION,
                folders: Vec::new(),
                tracks: Vec::new(),
            },
        )
        .expect("seed");
        let cache_dir = temp_dir("kay-lib-concurrent-dupes-cache");
        let store = Arc::new(LibraryStore::new(dir.clone()));
        let barrier = Arc::new(Barrier::new(2));
        let mut handles = Vec::new();
        for _ in 0..2 {
            let store = Arc::clone(&store);
            let barrier = Arc::clone(&barrier);
            let cache = cache_dir.clone();
            handles.push(std::thread::spawn(move || {
                barrier.wait();
                store
                    .with_locked_dir(|dir| {
                        let doc = load(dir).map_err(|e| e.to_string())?;
                        let mut files = vec![DiscoveredFile {
                            path: "/music/same.mp3".into(),
                            size_bytes: 10,
                            extension: "mp3".into(),
                            tags: None,
                            artwork: None,
                        }];
                        let merge = merge_scan(&doc, "/music", &mut files, 1, &cache);
                        let merged = apply_merge(&doc, &merge);
                        std::thread::sleep(std::time::Duration::from_millis(15));
                        save(dir, &merged).map_err(|e| e.to_string())
                    })
                    .expect("scan");
            }));
        }
        for h in handles {
            h.join().expect("join");
        }
        let final_doc = load(&dir).expect("final");
        assert_eq!(final_doc.tracks.len(), 1);
        assert_eq!(final_doc.tracks[0].path, "/music/same.mp3");
        fs::remove_dir_all(&dir).ok();
        fs::remove_dir_all(&cache_dir).ok();
    }

    #[test]
    fn corrupted_library_is_never_overwritten_by_targeted_update() {
        let dir = temp_dir("kay-lib-corrupt-targeted");
        let raw = b"{ definitely not json";
        fs::write(dir.join(FILE_NAME), raw).expect("write corrupt");
        assert!(load(&dir).is_err());
        // The command path is load -> set_track_duration -> save; load fails
        // first, so the raw file remains untouched.
        assert_eq!(fs::read(dir.join(FILE_NAME)).expect("raw preserved"), raw);
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn rescan_fills_existing_track_metadata_and_artwork_fill_only() {
        use crate::metadata_reader::FileTags;
        let cache_dir = temp_dir("kay-b4-rescan-cache");
        let mut existing = sample_track("/music/a.mp3");
        existing.duration_ms = Some(1000);
        let document = LibraryDocument {
            schema_version: LIBRARY_SCHEMA_VERSION,
            folders: Vec::new(),
            tracks: vec![existing],
        };
        let artwork_bytes = vec![0xFF_u8, 0xD8, 0xFF, 1, 2, 3];
        let mut files = vec![DiscoveredFile {
            path: "/music/a.mp3".into(),
            size_bytes: 10,
            extension: "mp3".into(),
            tags: Some(FileTags {
                title: Some("Scanned Title".into()),
                artist: Some("Scanned Artist".into()),
                album: Some("Scanned Album".into()),
                album_artist: Some("Scanned Album Artist".into()),
                year: Some(2024),
                genre: Some("Rock".into()),
                duration_ms: Some(9999),
                ..Default::default()
            }),
            artwork: Some((artwork_bytes.clone(), "png".into())),
        }];
        let merge = merge_scan(&document, "/music", &mut files, 10, &cache_dir);
        assert_eq!(merge.added.len(), 0);
        assert_eq!(merge.updated.len(), 1);
        let merged = apply_merge(&document, &merge);
        let track = &merged.tracks[0];
        assert_eq!(track.title.as_deref(), Some("Scanned Title"));
        assert_eq!(track.artist.as_deref(), Some("Scanned Artist"));
        assert_eq!(track.album.as_deref(), Some("Scanned Album"));
        assert_eq!(track.album_artist.as_deref(), Some("Scanned Album Artist"));
        assert_eq!(track.year, Some(2024));
        assert_eq!(track.genre.as_deref(), Some("Rock"));
        // Existing duration wins over scan metadata (fill-only).
        assert_eq!(track.duration_ms, Some(1000));
        let artwork_key = track.artwork_key.clone().expect("artwork populated");
        assert_eq!(
            crate::metadata_reader::load_artwork(&cache_dir, &artwork_key),
            Some(artwork_bytes)
        );
        // Persisted and reloaded after restart keeps both tags and artwork.
        save(&cache_dir.join("lib"), &merged).expect("save");
        let reloaded = load(&cache_dir.join("lib")).expect("reload");
        assert_eq!(reloaded.tracks[0].title.as_deref(), Some("Scanned Title"));
        assert_eq!(
            reloaded.tracks[0].artwork_key.as_deref(),
            Some(artwork_key.as_str())
        );
        fs::remove_dir_all(&cache_dir).ok();
    }

    #[test]
    fn rescan_does_not_overwrite_existing_non_empty_tags_or_artwork() {
        use crate::metadata_reader::FileTags;
        let cache_dir = temp_dir("kay-b4-rescan-preserve-cache");
        let mut existing = sample_track("/music/a.flac");
        existing.title = Some("Manual Title".into());
        existing.artist = Some("Manual Artist".into());
        existing.artwork_key = Some("manual-art.png".into());
        let document = LibraryDocument {
            schema_version: LIBRARY_SCHEMA_VERSION,
            folders: Vec::new(),
            tracks: vec![existing],
        };
        let mut files = vec![DiscoveredFile {
            path: "/music/a.flac".into(),
            size_bytes: 10,
            extension: "flac".into(),
            tags: Some(FileTags {
                title: Some("File Title".into()),
                artist: Some("File Artist".into()),
                album: Some("Filled Album".into()),
                ..Default::default()
            }),
            artwork: Some((vec![1, 2, 3], "png".into())),
        }];
        let merge = merge_scan(&document, "/music", &mut files, 10, &cache_dir);
        assert_eq!(merge.updated.len(), 1);
        let merged = apply_merge(&document, &merge);
        let track = &merged.tracks[0];
        assert_eq!(track.title.as_deref(), Some("Manual Title"));
        assert_eq!(track.artist.as_deref(), Some("Manual Artist"));
        assert_eq!(track.album.as_deref(), Some("Filled Album"));
        assert_eq!(track.artwork_key.as_deref(), Some("manual-art.png"));
        // Existing trackId stayed stable.
        assert_eq!(track.id, document.tracks[0].id);
        fs::remove_dir_all(&cache_dir).ok();
    }

    #[test]
    fn rescan_does_not_duplicate_existing_tracks() {
        let cache_dir = temp_dir("kay-b4-rescan-dupes-cache");
        let document = LibraryDocument {
            schema_version: LIBRARY_SCHEMA_VERSION,
            folders: Vec::new(),
            tracks: vec![sample_track("/music/a.mp3")],
        };
        let mut files = vec![DiscoveredFile {
            path: "/music/a.mp3".into(),
            size_bytes: 20, // changed size only
            extension: "mp3".into(),
            tags: None,
            artwork: None,
        }];
        let merge = merge_scan(&document, "/music", &mut files, 10, &cache_dir);
        assert_eq!(merge.added.len(), 0);
        assert_eq!(merge.updated.len(), 1);
        let merged = apply_merge(&document, &merge);
        assert_eq!(merged.tracks.len(), 1);
        assert_eq!(merged.tracks[0].path, "/music/a.mp3");
        assert_eq!(merged.tracks[0].id, document.tracks[0].id);
        fs::remove_dir_all(&cache_dir).ok();
    }

    #[test]
    fn rescan_fill_only_handles_common_audio_formats() {
        use crate::metadata_reader::FileTags;
        let cache_dir = temp_dir("kay-b4-rescan-formats-cache");
        for extension in ["mp3", "flac", "ogg", "opus", "m4a", "wav"] {
            let path = format!("/music/song.{extension}");
            let document = LibraryDocument {
                schema_version: LIBRARY_SCHEMA_VERSION,
                folders: Vec::new(),
                tracks: vec![sample_track(&path)],
            };
            let mut files = vec![DiscoveredFile {
                path: path.clone(),
                size_bytes: 10,
                extension: extension.into(),
                tags: Some(FileTags {
                    title: Some(format!("Title {extension}")),
                    ..Default::default()
                }),
                artwork: Some((
                    vec![0x89, b'P', b'N', b'G', extension.as_bytes()[0]],
                    "png".into(),
                )),
            }];
            let merge = merge_scan(&document, "/music", &mut files, 10, &cache_dir);
            let merged = apply_merge(&document, &merge);
            let track = &merged.tracks[0];
            assert_eq!(
                track.title.as_deref(),
                Some(format!("Title {extension}").as_str())
            );
            assert!(track.artwork_key.is_some(), "artwork for {extension}");
        }
        fs::remove_dir_all(&cache_dir).ok();
    }

    #[test]
    fn explicit_reread_clears_artwork_on_confirmed_absence_and_keeps_on_read_error() {
        use crate::metadata_reader::{ExtractedPicture, FileTags};
        let cache_dir = temp_dir("kay-b4-reread-cache");
        // Confirmed absence: successful read with None clears stale key.
        let mut track = sample_track("/music/a.mp3");
        track.artwork_key = Some("stale.png".into());
        track.title = Some("Old".into());
        let outcome: Result<(FileTags, Option<ExtractedPicture>), String> = Ok((
            FileTags {
                title: Some("New".into()),
                ..Default::default()
            },
            None,
        ));
        apply_reread_outcome(&mut track, outcome, &cache_dir).expect("reread ok");
        assert_eq!(track.title.as_deref(), Some("New"));
        assert_eq!(
            track.artwork_key, None,
            "cover removal must clear stale key"
        );

        // Temporary read error: old artwork/tags must remain.
        let mut failing = sample_track("/music/b.mp3");
        failing.artwork_key = Some("keep.png".into());
        failing.title = Some("Keep Me".into());
        let error: Result<(FileTags, Option<ExtractedPicture>), String> =
            Err("tag read failed: io timeout".into());
        assert!(apply_reread_outcome(&mut failing, error, &cache_dir).is_err());
        assert_eq!(failing.artwork_key.as_deref(), Some("keep.png"));
        assert_eq!(failing.title.as_deref(), Some("Keep Me"));

        // Replacement: new picture yields a new cache key.
        let mut replaced = sample_track("/music/c.mp3");
        replaced.artwork_key = Some("old.png".into());
        let new_bytes = vec![0xFF, 0xD8, 0xFF, 9, 8, 7];
        let outcome: Result<(FileTags, Option<ExtractedPicture>), String> = Ok((
            FileTags {
                artist: Some("Fresh Artist".into()),
                ..Default::default()
            },
            Some((new_bytes.clone(), "jpg".into())),
        ));
        apply_reread_outcome(&mut replaced, outcome, &cache_dir).expect("replace ok");
        let key = replaced.artwork_key.clone().expect("new key");
        assert_ne!(key, "old.png");
        assert_eq!(
            crate::metadata_reader::load_artwork(&cache_dir, &key),
            Some(new_bytes)
        );
        assert_eq!(replaced.artist.as_deref(), Some("Fresh Artist"));
        fs::remove_dir_all(&cache_dir).ok();
    }
}
