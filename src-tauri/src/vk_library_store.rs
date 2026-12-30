//! Separate persistent storage for the user's imported VK Music library.
//!
//! KAY's local `library.json` remains untouched and keeps its own schema and
//! filesystem semantics (folders, rescans, local files). VK records live in
//! `vk_library.json` in the same app-data directory, written atomically with
//! the same temp-file + rename pattern. No cookies, tokens or stream URLs are
//! stored here.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::thread;
use std::time::Duration;

use serde::{Deserialize, Serialize};

use crate::vk::{VK_PROVIDER_ID, VkAlbum, VkArtist, VkTrack, VkTrackRef};

fn default_true() -> bool {
    true
}

pub const VK_LIBRARY_SCHEMA_VERSION: u32 = 1;
pub const VK_LIBRARY_METADATA_VERSION: u32 = 2;
pub const VK_LIBRARY_PROVIDER_ID: &str = VK_PROVIDER_ID;
const FILE_NAME: &str = "vk_library.json";
const TEMP_NAME: &str = "vk_library.json.tmp";

const STAGE_LOAD_READ: &str = "load.read";
const STAGE_SAVE_CREATE_DIRECTORY: &str = "save.create_directory";
const STAGE_SAVE_SERIALIZE: &str = "save.serialize";
const STAGE_SAVE_CREATE_TEMP: &str = "save.create_temp";
const STAGE_SAVE_WRITE_TEMP: &str = "save.write_temp";
const STAGE_SAVE_SYNC_TEMP: &str = "save.sync_temp";
const STAGE_SAVE_REPLACE: &str = "save.replace";

/// A small, fixed number of attempts for reads and atomic saves. Never wait
/// indefinitely on a transient Windows sharing/access-denied lock.
const IO_RETRY_ATTEMPTS: u32 = 5;
const IO_RETRY_BACKOFF_MS: u64 = 50;

/// One persisted VK track. `id` is the stable KAY path `vk:owner_id:audio_id`;
/// the stream URL is intentionally absent and only `can_resolve_stream`/
/// `available` flags survive.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct VkLibraryTrack {
    pub id: String,
    pub provider_id: String,
    pub track_ref: VkTrackRef,
    pub title: String,
    pub artist: Option<String>,
    pub artists: Vec<VkArtist>,
    pub album: Option<VkAlbum>,
    pub duration_sec: Option<u32>,
    pub artwork_url: Option<String>,
    pub has_lyrics: Option<bool>,
    pub explicit: Option<bool>,
    /// VK file fingerprint shared by the source audio and its library copy.
    #[serde(default)]
    pub file_id: Option<String>,
    #[serde(default)]
    pub genre_id: Option<i32>,
    #[serde(default)]
    pub genre: Option<String>,
    #[serde(default)]
    pub release_audio_id: Option<String>,
    /// Schema version of extended metadata enrichment for this record.
    #[serde(default)]
    pub metadata_version: u32,
    /// Whether this entry currently belongs to the user's VK My Music.
    #[serde(default = "default_true")]
    pub in_my_music: bool,
    /// Original source refs mapped to this library copy via `audio.add`.
    #[serde(default)]
    pub source_refs: Vec<VkTrackRef>,
    pub can_resolve_stream: bool,
    pub available: bool,
    pub position: Option<u64>,
    pub added_at_ms: u64,
    pub updated_at_ms: u64,
    pub last_seen_at_ms: u64,
    pub missing_since_ms: Option<u64>,
}

impl VkLibraryTrack {
    pub fn from_vk(track: &VkTrack, now_ms: u64, position: Option<u64>) -> Self {
        let available = track.can_resolve_stream;
        Self {
            id: format!("{}:{}", track.provider_id, track.id),
            provider_id: track.provider_id.clone(),
            track_ref: track.track_ref,
            title: track.title.clone(),
            artist: track.artist.clone(),
            artists: track.artists.clone(),
            album: track.album.clone(),
            duration_sec: track.duration_sec,
            artwork_url: track.artwork_url.clone(),
            has_lyrics: track.has_lyrics,
            explicit: track.explicit,
            file_id: track.file_id.clone(),
            genre_id: track.genre_id,
            genre: track.genre.clone(),
            release_audio_id: track.release_audio_id.clone(),
            metadata_version: VK_LIBRARY_METADATA_VERSION,
            in_my_music: true,
            source_refs: Vec::new(),
            can_resolve_stream: track.can_resolve_stream,
            available,
            position,
            added_at_ms: now_ms,
            updated_at_ms: now_ms,
            last_seen_at_ms: now_ms,
            missing_since_ms: None,
        }
    }

    fn apply_vk_metadata(&mut self, track: &VkTrack, now_ms: u64, position: Option<u64>) -> bool {
        let mut changed = false;
        let metadata_changed = self.title != track.title
            || self.artist != track.artist
            || self.artists != track.artists
            || self.album != track.album
            || self.duration_sec != track.duration_sec
            || self.artwork_url != track.artwork_url
            || self.has_lyrics != track.has_lyrics
            || self.explicit != track.explicit
            || self.file_id != track.file_id
            || self.genre_id != track.genre_id
            || self.genre != track.genre
            || self.release_audio_id != track.release_audio_id
            || self.provider_id != track.provider_id
            || self.track_ref != track.track_ref;
        if metadata_changed {
            self.title = track.title.clone();
            self.artist = track.artist.clone();
            self.artists = track.artists.clone();
            self.album = track.album.clone();
            self.duration_sec = track.duration_sec;
            self.artwork_url = track.artwork_url.clone();
            self.has_lyrics = track.has_lyrics;
            self.explicit = track.explicit;
            self.file_id = track.file_id.clone();
            self.genre_id = track.genre_id;
            self.genre = track.genre.clone();
            self.release_audio_id = track.release_audio_id.clone();
            self.provider_id = track.provider_id.clone();
            self.track_ref = track.track_ref;
            changed = true;
        }
        if self.can_resolve_stream != track.can_resolve_stream {
            self.can_resolve_stream = track.can_resolve_stream;
            changed = true;
        }
        if self.available != track.can_resolve_stream {
            self.available = track.can_resolve_stream;
            changed = true;
        }
        if self.position != position {
            self.position = position;
            changed = true;
        }
        if self.missing_since_ms.is_some() {
            self.missing_since_ms = None;
            changed = true;
        }
        if !self.in_my_music {
            self.in_my_music = true;
            changed = true;
        }
        if self.metadata_version != VK_LIBRARY_METADATA_VERSION {
            self.metadata_version = VK_LIBRARY_METADATA_VERSION;
            changed = true;
        }
        self.last_seen_at_ms = now_ms;
        if changed {
            self.updated_at_ms = now_ms;
        }
        changed
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct VkLibrarySyncState {
    /// Last clean, full scan completion (successful import).
    pub last_successful_import_ms: Option<u64>,
    /// Last completed import/sync attempt (even partial/error/cancelled).
    pub last_sync_ms: Option<u64>,
    /// "never" | "success" | "partial" | "error" | "cancelled"
    pub last_status: String,
    pub last_error: Option<String>,
    pub reported_total: Option<u64>,
    pub returned_count: u64,
    pub partial: bool,
    pub missing_marked: u64,
}

impl Default for VkLibrarySyncState {
    fn default() -> Self {
        Self {
            last_successful_import_ms: None,
            last_sync_ms: None,
            last_status: "never".to_string(),
            last_error: None,
            reported_total: None,
            returned_count: 0,
            partial: false,
            missing_marked: 0,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct VkLibraryDocument {
    pub schema_version: u32,
    pub provider_id: String,
    pub tracks: Vec<VkLibraryTrack>,
    pub sync: VkLibrarySyncState,
}

impl VkLibraryDocument {
    pub fn empty() -> Self {
        Self {
            schema_version: VK_LIBRARY_SCHEMA_VERSION,
            provider_id: VK_LIBRARY_PROVIDER_ID.to_string(),
            tracks: Vec::new(),
            sync: VkLibrarySyncState::default(),
        }
    }
}

/// One fetched library item with its source order position.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VkImportTrack {
    pub position: u64,
    pub track: VkTrack,
}

/// Input to one merge/import attempt.
pub struct VkImportInput<'a> {
    pub items: &'a [VkImportTrack],
    pub complete: bool,
    pub cancelled: bool,
    pub error: Option<&'a str>,
    pub reported_total: Option<u64>,
    pub returned_count: u64,
    pub pages: u32,
    pub invalid_skipped: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct VkImportOutcome {
    pub added: usize,
    pub updated: usize,
    pub unchanged: usize,
    pub duplicates_skipped: usize,
    pub invalid_skipped: usize,
    pub missing_marked: usize,
    pub total_reported: Option<u64>,
    pub returned_count: u64,
    pub pages: u32,
    pub partial: bool,
    pub cancelled: bool,
    pub error: Option<String>,
    pub document: VkLibraryDocument,
}

#[derive(Debug)]
pub enum VkLibraryStoreError {
    Io {
        stage: &'static str,
        os_code: Option<i32>,
        message: String,
    },
    Corrupted {
        path: String,
        error: String,
    },
    UnsupportedSchema {
        path: String,
        version: u32,
    },
    WrongProvider {
        provider_id: String,
    },
}

impl std::fmt::Display for VkLibraryStoreError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Io {
                stage,
                os_code,
                message,
            } => {
                write!(f, "VK library io error at {stage}")?;
                if let Some(code) = os_code {
                    write!(f, " (os error {code})")?;
                }
                write!(f, ": {message}")
            }
            Self::Corrupted { path, error } => {
                write!(f, "corrupted VK library file {path}: {error}")
            }
            Self::UnsupportedSchema { path, version } => {
                write!(
                    f,
                    "unsupported VK library schema version {version} in {path}"
                )
            }
            Self::WrongProvider { provider_id } => {
                write!(f, "unexpected provider id in VK library: {provider_id}")
            }
        }
    }
}

/// Serializes all read-modify-write operations of one VK library file.
pub struct VkLibraryStore {
    root: PathBuf,
    gate: Mutex<()>,
}

impl VkLibraryStore {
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
            .map_err(|_| "VK library store mutex is poisoned".to_string())?;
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

fn io_failure(stage: &'static str, error: std::io::Error) -> VkLibraryStoreError {
    VkLibraryStoreError::Io {
        stage,
        os_code: error.raw_os_error(),
        message: error.to_string(),
    }
}

fn is_temporary_lock(error: &std::io::Error) -> bool {
    match error.raw_os_error() {
        Some(5) | Some(32) | Some(33) if cfg!(target_os = "windows") => true,
        Some(16) if cfg!(target_family = "unix") => true,
        _ => false,
    }
}

fn write_temp_and_replace(
    temp: &Path,
    target: &Path,
    payload: &[u8],
) -> Result<(), (&'static str, std::io::Error)> {
    let mut file = fs::File::create(temp).map_err(|error| (STAGE_SAVE_CREATE_TEMP, error))?;
    file.write_all(payload)
        .map_err(|error| (STAGE_SAVE_WRITE_TEMP, error))?;
    file.sync_all()
        .map_err(|error| (STAGE_SAVE_SYNC_TEMP, error))?;
    drop(file);
    fs::rename(temp, target).map_err(|error| (STAGE_SAVE_REPLACE, error))?;
    Ok(())
}

/// Load persisted VK library. Missing file → empty document; corrupted file
/// is reported and left untouched. Transient Windows sharing/access-denied
/// reads are retried a bounded number of times.
pub fn load(app_data_dir: &Path) -> Result<VkLibraryDocument, VkLibraryStoreError> {
    let path = library_file_path(app_data_dir);
    let mut attempt = 0;
    let raw = loop {
        attempt += 1;
        match fs::read(&path) {
            Ok(raw) => break raw,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                return Ok(VkLibraryDocument::empty());
            }
            Err(error) => {
                let retryable = is_temporary_lock(&error);
                let final_attempt = attempt >= IO_RETRY_ATTEMPTS;
                let failure = io_failure(STAGE_LOAD_READ, error);
                if !retryable || final_attempt {
                    return Err(failure);
                }
                thread::sleep(Duration::from_millis(
                    IO_RETRY_BACKOFF_MS * u64::from(attempt),
                ));
            }
        }
    };
    let document = serde_json::from_slice::<VkLibraryDocument>(&raw).map_err(|error| {
        VkLibraryStoreError::Corrupted {
            path: path.to_string_lossy().to_string(),
            error: error.to_string(),
        }
    })?;
    if document.schema_version != VK_LIBRARY_SCHEMA_VERSION {
        return Err(VkLibraryStoreError::UnsupportedSchema {
            path: path.to_string_lossy().to_string(),
            version: document.schema_version,
        });
    }
    if document.provider_id != VK_LIBRARY_PROVIDER_ID {
        return Err(VkLibraryStoreError::WrongProvider {
            provider_id: document.provider_id,
        });
    }
    Ok(document)
}

/// Save the VK library atomically (temp + fsync + rename), retrying a bounded
/// number of times when Windows reports a transient sharing/access-denied lock.
pub fn save(app_data_dir: &Path, document: &VkLibraryDocument) -> Result<(), VkLibraryStoreError> {
    fs::create_dir_all(app_data_dir)
        .map_err(|error| io_failure(STAGE_SAVE_CREATE_DIRECTORY, error))?;
    let payload = serde_json::to_vec_pretty(document).map_err(|error| VkLibraryStoreError::Io {
        stage: STAGE_SAVE_SERIALIZE,
        os_code: None,
        message: error.to_string(),
    })?;
    let temp = app_data_dir.join(TEMP_NAME);
    let target = library_file_path(app_data_dir);
    let mut attempt = 0;
    loop {
        attempt += 1;
        let (stage, error) = match write_temp_and_replace(&temp, &target, &payload) {
            Ok(()) => return Ok(()),
            Err(failure) => failure,
        };
        let retryable = is_temporary_lock(&error);
        let final_attempt = attempt >= IO_RETRY_ATTEMPTS;
        let failure = io_failure(stage, error);
        let _ = fs::remove_file(&temp);
        if !retryable || final_attempt {
            return Err(failure);
        }
        thread::sleep(Duration::from_millis(
            IO_RETRY_BACKOFF_MS * u64::from(attempt),
        ));
    }
}

/// Merge one import attempt into the persisted document. Pure function.
///
/// Policies:
/// - stable identity is `vk:owner_id:audio_id`; duplicates are collapsed;
/// - existing metadata is updated, `added_at_ms` is preserved;
/// - local tracks/playlists are never touched (separate file);
/// - missing VK tracks are NEVER deleted: on a complete scan they are marked
///   `available = false` with `missing_since_ms`, never dropped;
/// - partial/error/cancelled imports merge only the fetched records and do
///   not mark unseen tracks missing;
/// - `last_successful_import_ms` advances only for a clean full scan;
/// - partial is true whenever the source reported more items than it returned
///   or the scan did not finish cleanly.
pub fn apply_import(
    document: &VkLibraryDocument,
    input: &VkImportInput<'_>,
    now_ms: u64,
) -> VkImportOutcome {
    let mut by_id: HashMap<String, VkLibraryTrack> = document
        .tracks
        .iter()
        .cloned()
        .map(|track| (track.id.clone(), track))
        .collect();
    let mut seen_in_fetch: HashSet<String> = HashSet::new();
    let mut duplicates_skipped = 0usize;
    let mut added = 0usize;
    let mut updated = 0usize;
    let mut unchanged = 0usize;

    for item in input.items {
        let stable_id = format!("{}:{}", item.track.provider_id, item.track.id);
        if !seen_in_fetch.insert(stable_id.clone()) {
            duplicates_skipped += 1;
            continue;
        }
        if let Some(existing) = by_id.get_mut(&stable_id) {
            if existing.apply_vk_metadata(&item.track, now_ms, Some(item.position)) {
                updated += 1;
            } else {
                unchanged += 1;
            }
        } else {
            let track = VkLibraryTrack::from_vk(&item.track, now_ms, Some(item.position));
            by_id.insert(stable_id, track);
            added += 1;
        }
    }

    let clean_complete = input.complete && !input.cancelled && input.error.is_none();
    let mut missing_marked = 0usize;
    if clean_complete {
        for track in by_id.values_mut() {
            if seen_in_fetch.contains(&track.id) {
                continue;
            }
            let was_available = track.available;
            let had_missing = track.missing_since_ms.is_some();
            if !was_available && had_missing {
                continue;
            }
            track.available = false;
            track.in_my_music = false;
            if track.missing_since_ms.is_none() {
                track.missing_since_ms = Some(now_ms);
            }
            if was_available {
                track.updated_at_ms = now_ms;
                missing_marked += 1;
            }
        }
    }

    let mut tracks: Vec<VkLibraryTrack> = by_id.into_values().collect();
    tracks.sort_by(|a, b| {
        a.position
            .unwrap_or(u64::MAX)
            .cmp(&b.position.unwrap_or(u64::MAX))
            .then_with(|| a.id.cmp(&b.id))
    });

    let cursor_past_total = input
        .reported_total
        .map(|total| input.returned_count < total)
        .unwrap_or(false);
    let partial = !clean_complete || cursor_past_total;
    let last_status = if input.cancelled {
        "cancelled"
    } else if input.error.is_some() {
        "error"
    } else if partial {
        "partial"
    } else {
        "success"
    };

    let mut sync = document.sync.clone();
    sync.last_sync_ms = Some(now_ms);
    sync.last_status = last_status.to_string();
    sync.last_error = input.error.map(str::to_string);
    sync.reported_total = input.reported_total;
    sync.returned_count = input.returned_count;
    sync.partial = partial;
    sync.missing_marked = missing_marked as u64;
    if clean_complete {
        sync.last_successful_import_ms = Some(now_ms);
    }

    let next_document = VkLibraryDocument {
        schema_version: VK_LIBRARY_SCHEMA_VERSION,
        provider_id: VK_LIBRARY_PROVIDER_ID.to_string(),
        tracks,
        sync,
    };

    VkImportOutcome {
        added,
        updated,
        unchanged,
        duplicates_skipped,
        invalid_skipped: input.invalid_skipped,
        missing_marked,
        total_reported: input.reported_total,
        returned_count: input.returned_count,
        pages: input.pages,
        partial,
        cancelled: input.cancelled,
        error: input.error.map(str::to_string),
        document: next_document,
    }
}

/// Result of resolving whether a track belongs to VK My Music in the KAY
/// snapshot. `matched_by` describes how the local record was found.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct VkCollectionState {
    pub provider_id: String,
    pub track_ref: VkTrackRef,
    pub in_my_music: bool,
    pub library_track_id: Option<String>,
    pub matched_by: Option<String>,
    pub verified_with_vk: bool,
    pub error: Option<String>,
}

pub fn find_collection_match<'a>(
    document: &'a VkLibraryDocument,
    track_ref: VkTrackRef,
    file_id: Option<&str>,
) -> Option<(&'a VkLibraryTrack, &'static str)> {
    let exact_id = format!("{VK_PROVIDER_ID}:{track_ref}");
    if let Some(track) = document
        .tracks
        .iter()
        .find(|track| track.id == exact_id && track.in_my_music)
    {
        return Some((track, "id"));
    }
    if let Some(track) = document
        .tracks
        .iter()
        .find(|track| track.in_my_music && track.source_refs.contains(&track_ref))
    {
        return Some((track, "source_link"));
    }
    if let Some(file_id) = file_id.map(str::trim).filter(|value| !value.is_empty()) {
        if let Some(track) = document
            .tracks
            .iter()
            .find(|track| track.in_my_music && track.file_id.as_deref() == Some(file_id))
        {
            return Some((track, "file_id"));
        }
    }
    // Report an explicit inactive match so the UI can show "not in My Music"
    // instead of treating it as an unknown track.
    if let Some(track) = document.tracks.iter().find(|track| track.id == exact_id) {
        return Some((track, "id"));
    }
    if let Some(track) = document
        .tracks
        .iter()
        .find(|track| track.source_refs.contains(&track_ref))
    {
        return Some((track, "source_link"));
    }
    if let Some(file_id) = file_id.map(str::trim).filter(|value| !value.is_empty()) {
        if let Some(track) = document
            .tracks
            .iter()
            .find(|track| track.file_id.as_deref() == Some(file_id))
        {
            return Some((track, "file_id"));
        }
    }
    None
}

pub fn collection_state(
    document: &VkLibraryDocument,
    track_ref: VkTrackRef,
    file_id: Option<&str>,
) -> VkCollectionState {
    match find_collection_match(document, track_ref, file_id) {
        Some((track, matched_by)) => VkCollectionState {
            provider_id: VK_PROVIDER_ID.to_string(),
            track_ref,
            in_my_music: track.in_my_music,
            library_track_id: Some(track.id.clone()),
            matched_by: Some(matched_by.to_string()),
            verified_with_vk: false,
            error: None,
        },
        None => VkCollectionState {
            provider_id: VK_PROVIDER_ID.to_string(),
            track_ref,
            in_my_music: false,
            library_track_id: None,
            matched_by: None,
            verified_with_vk: false,
            error: None,
        },
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct VkLibraryAddOutcome {
    pub already_added: bool,
    pub track_id: String,
    pub document: VkLibraryDocument,
}

fn sort_tracks(tracks: &mut [VkLibraryTrack]) {
    tracks.sort_by(|a, b| {
        a.position
            .unwrap_or(u64::MAX)
            .cmp(&b.position.unwrap_or(u64::MAX))
            .then_with(|| a.id.cmp(&b.id))
    });
}

fn apply_track_payload(track: &mut VkLibraryTrack, payload: &VkTrack, now_ms: u64) {
    track.provider_id = payload.provider_id.clone();
    track.track_ref = payload.track_ref;
    track.title = payload.title.clone();
    track.artist = payload.artist.clone();
    track.artists = payload.artists.clone();
    track.album = payload.album.clone();
    track.duration_sec = payload.duration_sec;
    track.artwork_url = payload.artwork_url.clone();
    track.has_lyrics = payload.has_lyrics;
    track.explicit = payload.explicit;
    track.file_id = payload.file_id.clone();
    track.genre_id = payload.genre_id;
    track.genre = payload.genre.clone();
    track.release_audio_id = payload.release_audio_id.clone();
    track.metadata_version = VK_LIBRARY_METADATA_VERSION;
    track.can_resolve_stream = payload.can_resolve_stream;
    track.available = payload.can_resolve_stream;
    track.in_my_music = true;
    track.missing_since_ms = None;
    track.last_seen_at_ms = now_ms;
    track.updated_at_ms = now_ms;
}

/// Merge a successful `audio.add` result into the VK library.
///
/// Idempotency: if an active source/file match already exists, the document is
/// returned unchanged with `already_added = true`. A previously removed KAY
/// record for the same source is reactivated in place (preserving added_at /
/// position) with the new VK copy id, so no duplicate KAY entry is created.
pub fn apply_added_track(
    document: &VkLibraryDocument,
    source_ref: VkTrackRef,
    new_track: &VkTrack,
    now_ms: u64,
) -> VkLibraryAddOutcome {
    if let Some((existing, _)) =
        find_collection_match_any_active(document, source_ref, new_track.file_id.as_deref())
    {
        return VkLibraryAddOutcome {
            already_added: true,
            track_id: existing.id.clone(),
            document: document.clone(),
        };
    }

    let mut tracks = document.tracks.clone();
    let target_id = format!("{VK_PROVIDER_ID}:{}", new_track.id);
    let target_ref = new_track.track_ref;
    let existing_index = tracks
        .iter()
        .position(|track| track.id == target_id)
        .or_else(|| {
            tracks
                .iter()
                .position(|track| track.source_refs.contains(&source_ref))
        })
        .or_else(|| {
            new_track.file_id.as_deref().and_then(|file_id| {
                tracks
                    .iter()
                    .position(|track| track.file_id.as_deref() == Some(file_id))
            })
        });

    let track_id = if let Some(index) = existing_index {
        let track = &mut tracks[index];
        track.id = target_id.clone();
        apply_track_payload(track, new_track, now_ms);
        track.track_ref = target_ref;
        if !track.source_refs.contains(&source_ref) {
            track.source_refs.push(source_ref);
        }
        target_id
    } else {
        for track in &mut tracks {
            track.position = Some(track.position.unwrap_or(0).saturating_add(1));
        }
        let mut track = VkLibraryTrack::from_vk(new_track, now_ms, Some(0));
        track.track_ref = target_ref;
        track.source_refs.push(source_ref);
        tracks.push(track);
        target_id
    };
    sort_tracks(&mut tracks);
    VkLibraryAddOutcome {
        already_added: false,
        track_id,
        document: VkLibraryDocument {
            schema_version: VK_LIBRARY_SCHEMA_VERSION,
            provider_id: VK_LIBRARY_PROVIDER_ID.to_string(),
            tracks,
            sync: document.sync.clone(),
        },
    }
}

fn find_collection_match_any_active<'a>(
    document: &'a VkLibraryDocument,
    track_ref: VkTrackRef,
    file_id: Option<&str>,
) -> Option<(&'a VkLibraryTrack, &'static str)> {
    let state = collection_state(document, track_ref, file_id);
    if !state.in_my_music {
        return None;
    }
    find_collection_match(document, track_ref, file_id)
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct VkLibraryRemoveOutcome {
    pub removed: bool,
    pub already_absent: bool,
    pub track_id: Option<String>,
    pub document: VkLibraryDocument,
}

/// Mark a track as removed from VK My Music without deleting its KAY record,
/// metadata, playlist/queue references or local files.
pub fn apply_removed_track(
    document: &VkLibraryDocument,
    requested_ref: VkTrackRef,
    file_id: Option<&str>,
    now_ms: u64,
) -> VkLibraryRemoveOutcome {
    let state = collection_state(document, requested_ref, file_id);
    let Some(library_track_id) = state.library_track_id.clone() else {
        return VkLibraryRemoveOutcome {
            removed: false,
            already_absent: true,
            track_id: None,
            document: document.clone(),
        };
    };
    let Some(index) = document
        .tracks
        .iter()
        .position(|track| track.id == library_track_id)
    else {
        return VkLibraryRemoveOutcome {
            removed: false,
            already_absent: true,
            track_id: None,
            document: document.clone(),
        };
    };
    if !document.tracks[index].in_my_music {
        return VkLibraryRemoveOutcome {
            removed: false,
            already_absent: true,
            track_id: Some(library_track_id),
            document: document.clone(),
        };
    }
    let mut tracks = document.tracks.clone();
    let track = &mut tracks[index];
    track.in_my_music = false;
    track.available = false;
    track.can_resolve_stream = false;
    if track.missing_since_ms.is_none() {
        track.missing_since_ms = Some(now_ms);
    }
    track.updated_at_ms = now_ms;
    VkLibraryRemoveOutcome {
        removed: true,
        already_absent: false,
        track_id: Some(library_track_id),
        document: VkLibraryDocument {
            schema_version: VK_LIBRARY_SCHEMA_VERSION,
            provider_id: VK_LIBRARY_PROVIDER_ID.to_string(),
            tracks,
            sync: document.sync.clone(),
        },
    }
}

/// Resolve the source ref to send to `audio.add` for a requested track ref:
/// if the request matches an inactive KAY record with a stored source link,
/// reuse its source ref; otherwise use the requested ref itself.
pub fn resolve_add_source_ref(
    document: &VkLibraryDocument,
    requested_ref: VkTrackRef,
) -> VkTrackRef {
    if let Some((stored, _)) = find_collection_match(document, requested_ref, None) {
        if let Some(source) = stored.source_refs.first() {
            return *source;
        }
    }
    requested_ref
}

/// Resolve the stored library copy ref to pass to `audio.delete` for a
/// requested track ref (source or library copy). Prefers a stored match.
pub fn resolve_delete_target_ref(
    document: &VkLibraryDocument,
    requested_ref: VkTrackRef,
    file_id: Option<&str>,
) -> Option<VkTrackRef> {
    find_collection_match(document, requested_ref, file_id).map(|(track, _)| track.track_ref)
}

/// Ref returned when a record's extended metadata is missing/outdated.
pub fn tracks_needing_enrichment(document: &VkLibraryDocument) -> Vec<VkTrackRef> {
    document
        .tracks
        .iter()
        .filter(|track| track.in_my_music && track.metadata_version < VK_LIBRARY_METADATA_VERSION)
        .map(|track| track.track_ref)
        .collect()
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct VkEnrichOutcome {
    pub updated: usize,
    pub missing: usize,
    pub remaining: usize,
    pub error: Option<String>,
    pub document: VkLibraryDocument,
}

/// Apply read-only metadata enrichment without changing stable ids, import
/// timestamps/order, source links, membership or local data.
pub fn apply_metadata_enrichment(
    document: &VkLibraryDocument,
    fetched: &[VkTrack],
    attempted: &[VkTrackRef],
    now_ms: u64,
) -> VkEnrichOutcome {
    let mut tracks = document.tracks.clone();
    let mut updated = 0usize;
    let mut missing = 0usize;
    for track in &mut tracks {
        if !track.in_my_music {
            continue;
        }
        let Some(index) = attempted
            .iter()
            .position(|track_ref| *track_ref == track.track_ref)
        else {
            continue;
        };
        let before = track.clone();
        match fetched
            .iter()
            .find(|item| item.track_ref == track.track_ref)
        {
            Some(payload) => {
                track.title = payload.title.clone();
                track.artist = payload.artist.clone();
                track.artists = payload.artists.clone();
                track.album = payload.album.clone();
                track.duration_sec = payload.duration_sec;
                track.artwork_url = payload.artwork_url.clone();
                track.has_lyrics = payload.has_lyrics;
                track.explicit = payload.explicit;
                track.file_id = payload.file_id.clone();
                track.genre_id = payload.genre_id;
                track.genre = payload.genre.clone();
                track.release_audio_id = payload.release_audio_id.clone();
                track.metadata_version = VK_LIBRARY_METADATA_VERSION;
                track.last_seen_at_ms = now_ms;
                if *track != before {
                    track.updated_at_ms = now_ms;
                    updated += 1;
                }
            }
            None => {
                let _ = index;
                missing += 1;
                track.metadata_version = VK_LIBRARY_METADATA_VERSION;
            }
        }
    }
    let remaining = tracks
        .iter()
        .filter(|track| track.in_my_music && track.metadata_version < VK_LIBRARY_METADATA_VERSION)
        .count();
    VkEnrichOutcome {
        updated,
        missing,
        remaining,
        error: None,
        document: VkLibraryDocument {
            schema_version: VK_LIBRARY_SCHEMA_VERSION,
            provider_id: VK_LIBRARY_PROVIDER_ID.to_string(),
            tracks,
            sync: document.sync.clone(),
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("{name}-{}", std::process::id()));
        fs::remove_dir_all(&dir).ok();
        fs::create_dir_all(&dir).unwrap_or_else(|error| panic!("mkdir {}: {error}", dir.display()));
        dir
    }

    fn document_with_status(status: &str) -> VkLibraryDocument {
        let mut document = VkLibraryDocument::empty();
        document.sync.last_status = status.to_string();
        document
    }

    #[test]
    fn resave_replaces_document_and_cleans_temp() {
        let dir = temp_dir("kay-vk-store-resave");
        let first = document_with_status("first");
        let second = document_with_status("second");
        save(&dir, &first).expect("first save");
        save(&dir, &second).expect("resave");
        assert_eq!(load(&dir).expect("load"), second);
        assert!(!dir.join(TEMP_NAME).exists());
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn replace_failure_reports_stage_and_cleans_temp() {
        let dir = temp_dir("kay-vk-store-replace-fail");
        fs::create_dir_all(dir.join(FILE_NAME)).expect("block target");
        let document = document_with_status("first");
        let error = save(&dir, &document).unwrap_err();
        match error {
            VkLibraryStoreError::Io { stage, os_code, .. } => {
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
    fn save_error_display_names_stage_and_os_code() {
        let error = VkLibraryStoreError::Io {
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
    fn locked_source_uses_bounded_read_retry() {
        use std::os::windows::ffi::OsStrExt;
        use windows::core::PCWSTR;
        use windows::Win32::Foundation::CloseHandle;
        use windows::Win32::Storage::FileSystem::{
            CreateFileW, FILE_ATTRIBUTE_NORMAL, FILE_GENERIC_WRITE, FILE_SHARE_DELETE,
            FILE_SHARE_WRITE, OPEN_EXISTING,
        };

        let dir = temp_dir("kay-vk-store-locked-read");
        let document = document_with_status("first");
        save(&dir, &document).expect("seed document");
        let target = dir.join(FILE_NAME);
        let wide: Vec<u16> = target
            .as_os_str()
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();
        let handle = unsafe {
            CreateFileW(
                PCWSTR(wide.as_ptr()),
                FILE_GENERIC_WRITE.0,
                FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                None,
                OPEN_EXISTING,
                FILE_ATTRIBUTE_NORMAL,
                None,
            )
        }
        .expect("open with reading excluded from sharing");

        // Deny FILE_SHARE_READ: load must spend its bounded retry window and
        // report the read stage without discarding the persisted document.
        let started = std::time::Instant::now();
        let error = load(&dir).unwrap_err();
        let elapsed = started.elapsed();
        let expected_backoff_ms: u64 = (1..IO_RETRY_ATTEMPTS)
            .map(|attempt| u64::from(attempt) * IO_RETRY_BACKOFF_MS)
            .sum();
        match error {
            VkLibraryStoreError::Io { stage, os_code, .. } => {
                assert_eq!(stage, STAGE_LOAD_READ);
                assert!(matches!(os_code, Some(5) | Some(32)));
            }
            other => panic!("unexpected error: {other:?}"),
        }
        assert!(
            elapsed >= Duration::from_millis(expected_backoff_ms),
            "expected bounded read retry backoff, got {elapsed:?}"
        );

        unsafe {
            let _ = CloseHandle(handle);
        }
        assert_eq!(load(&dir).expect("document still readable"), document);
        fs::remove_dir_all(&dir).ok();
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

        let dir = temp_dir("kay-vk-store-locked");
        let first = document_with_status("first");
        let second = document_with_status("second");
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

        // Deliberately deny FILE_SHARE_DELETE: MoveFileExW cannot replace the
        // target, so save must use its bounded retry window and then fail
        // without damaging the previous document.
        let started = std::time::Instant::now();
        let error = save(&dir, &second).unwrap_err();
        let elapsed = started.elapsed();
        let expected_backoff_ms: u64 = (1..IO_RETRY_ATTEMPTS)
            .map(|attempt| u64::from(attempt) * IO_RETRY_BACKOFF_MS)
            .sum();
        match error {
            VkLibraryStoreError::Io { stage, os_code, .. } => {
                assert_eq!(stage, STAGE_SAVE_REPLACE);
                assert!(matches!(os_code, Some(5) | Some(32)));
            }
            other => panic!("unexpected error: {other:?}"),
        }
        assert!(
            elapsed >= Duration::from_millis(expected_backoff_ms),
            "expected bounded retry backoff, got {elapsed:?}"
        );
        assert!(!dir.join(TEMP_NAME).exists());

        unsafe {
            let _ = CloseHandle(handle);
        }
        assert_eq!(load(&dir).expect("previous data intact"), first);
        fs::remove_dir_all(&dir).ok();
    }
}
