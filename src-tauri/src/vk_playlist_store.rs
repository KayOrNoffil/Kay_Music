//! Separate persistent store for VK playlists (`vk_playlists.json`).
//!
//! Local KAY playlists (`playlists.json`) are never read or modified here.
//! VK playlists keep their own stable `vk:owner_id:playlist_id` identity,
//! metadata, ordered tracks and sync timestamps.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};

use crate::vk::{VK_PROVIDER_ID, VkAlbum, VkArtist, VkPlaylistInfo, VkTrack, VkTrackRef};
use crate::vk_library_store::VkImportTrack;

pub const VK_PLAYLISTS_SCHEMA_VERSION: u32 = 1;
const FILE_NAME: &str = "vk_playlists.json";
const TEMP_NAME: &str = "vk_playlists.json.tmp";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct VkPlaylistTrack {
    pub entry_id: String,
    pub track_ref: VkTrackRef,
    pub position: u64,
    pub title: String,
    pub artist: Option<String>,
    pub artists: Vec<VkArtist>,
    pub album: Option<VkAlbum>,
    pub duration_sec: Option<u32>,
    pub artwork_url: Option<String>,
    pub has_lyrics: Option<bool>,
    pub explicit: Option<bool>,
    pub file_id: Option<String>,
    pub genre_id: Option<i32>,
    pub genre: Option<String>,
    pub release_audio_id: Option<String>,
    pub available: bool,
}

pub fn playlist_track_from_vk(
    track: &VkTrack,
    position: u64,
    playlist_key: &str,
) -> VkPlaylistTrack {
    VkPlaylistTrack {
        entry_id: format!(
            "{playlist_key}:{position}:{}:{}",
            track.track_ref.owner_id, track.track_ref.audio_id
        ),
        track_ref: track.track_ref,
        position,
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
        available: track.can_resolve_stream,
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct VkPlaylist {
    pub id: String,
    pub provider_id: String,
    pub owner_id: i64,
    pub playlist_id: i64,
    pub title: String,
    pub description: Option<String>,
    pub kind: String,
    pub cover_url: Option<String>,
    pub year: Option<u32>,
    pub genres: Vec<String>,
    pub track_count: u64,
    pub followers: u64,
    pub plays: u64,
    pub created_at_sec: Option<u64>,
    pub updated_at_sec: Option<u64>,
    pub is_following: bool,
    pub is_owned: bool,
    pub original_owner_id: Option<i64>,
    pub original_playlist_id: Option<i64>,
    pub can_edit: bool,
    pub can_delete: bool,
    pub available: bool,
    pub added_at_ms: u64,
    pub synced_at_ms: u64,
    pub tracks_synced_at_ms: Option<u64>,
    pub tracks_complete: bool,
    pub tracks: Vec<VkPlaylistTrack>,
}

impl VkPlaylist {
    pub fn from_info(info: &VkPlaylistInfo, current_user_id: Option<i64>, now_ms: u64) -> Self {
        let is_owned = info.original_owner_id.is_none()
            && current_user_id
                .map(|user_id| info.owner_id == user_id)
                .unwrap_or(info.can_edit);
        Self {
            id: format!("{VK_PROVIDER_ID}:{}:{}", info.owner_id, info.playlist_id),
            provider_id: VK_PROVIDER_ID.to_string(),
            owner_id: info.owner_id,
            playlist_id: info.playlist_id,
            title: info.title.clone(),
            description: info.description.clone(),
            kind: info.kind.clone(),
            cover_url: info.cover_url.clone(),
            year: info.year,
            genres: info.genres.clone(),
            track_count: info.track_count,
            followers: info.followers,
            plays: info.plays,
            created_at_sec: info.created_at_sec,
            updated_at_sec: info.updated_at_sec,
            is_following: info.is_following,
            is_owned,
            original_owner_id: info.original_owner_id,
            original_playlist_id: info.original_playlist_id,
            can_edit: info.can_edit,
            can_delete: info.can_delete,
            available: true,
            added_at_ms: now_ms,
            synced_at_ms: now_ms,
            tracks_synced_at_ms: None,
            tracks_complete: false,
            tracks: Vec::new(),
        }
    }

    fn update_info(&mut self, info: &VkPlaylistInfo, current_user_id: Option<i64>, now_ms: u64) {
        self.title = info.title.clone();
        self.description = info.description.clone();
        self.kind = info.kind.clone();
        self.cover_url = info.cover_url.clone();
        self.year = info.year;
        self.genres = info.genres.clone();
        self.track_count = info.track_count;
        self.followers = info.followers;
        self.plays = info.plays;
        self.created_at_sec = info.created_at_sec;
        self.updated_at_sec = info.updated_at_sec;
        self.is_following = info.is_following;
        self.is_owned = info.original_owner_id.is_none()
            && current_user_id
                .map(|user_id| info.owner_id == user_id)
                .unwrap_or(info.can_edit);
        self.original_owner_id = info.original_owner_id;
        self.original_playlist_id = info.original_playlist_id;
        self.can_edit = info.can_edit;
        self.can_delete = info.can_delete;
        self.available = true;
        self.synced_at_ms = now_ms;
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct VkPlaylistSyncState {
    pub last_successful_sync_ms: Option<u64>,
    pub last_sync_ms: Option<u64>,
    pub last_status: String,
    pub last_error: Option<String>,
    pub reported_total: Option<u64>,
    pub returned_count: u64,
    pub partial: bool,
}

impl Default for VkPlaylistSyncState {
    fn default() -> Self {
        Self {
            last_successful_sync_ms: None,
            last_sync_ms: None,
            last_status: "never".to_string(),
            last_error: None,
            reported_total: None,
            returned_count: 0,
            partial: false,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct VkPlaylistsDocument {
    pub schema_version: u32,
    pub provider_id: String,
    pub playlists: Vec<VkPlaylist>,
    pub sync: VkPlaylistSyncState,
}

impl VkPlaylistsDocument {
    pub fn empty() -> Self {
        Self {
            schema_version: VK_PLAYLISTS_SCHEMA_VERSION,
            provider_id: VK_PROVIDER_ID.to_string(),
            playlists: Vec::new(),
            sync: VkPlaylistSyncState::default(),
        }
    }
}

#[derive(Debug)]
pub enum VkPlaylistStoreError {
    Io(String),
    Corrupted { path: String, error: String },
    UnsupportedSchema { path: String, version: u32 },
    WrongProvider { provider_id: String },
}

impl std::fmt::Display for VkPlaylistStoreError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Io(error) => write!(f, "VK playlists io error: {error}"),
            Self::Corrupted { path, error } => {
                write!(f, "corrupted VK playlists file {path}: {error}")
            }
            Self::UnsupportedSchema { path, version } => {
                write!(
                    f,
                    "unsupported VK playlists schema version {version} in {path}"
                )
            }
            Self::WrongProvider { provider_id } => {
                write!(f, "unexpected provider id in VK playlists: {provider_id}")
            }
        }
    }
}

pub struct VkPlaylistStore {
    root: PathBuf,
    gate: Mutex<()>,
}

impl VkPlaylistStore {
    pub fn new(root: PathBuf) -> Self {
        Self {
            root,
            gate: Mutex::new(()),
        }
    }

    pub fn with_locked_dir<T>(
        &self,
        work: impl FnOnce(&Path) -> Result<T, String>,
    ) -> Result<T, String> {
        let _guard = self
            .gate
            .lock()
            .map_err(|_| "VK playlists store mutex is poisoned".to_string())?;
        work(&self.root)
    }
}

pub fn playlists_file_path(app_data_dir: &Path) -> PathBuf {
    app_data_dir.join(FILE_NAME)
}

pub fn load(app_data_dir: &Path) -> Result<VkPlaylistsDocument, VkPlaylistStoreError> {
    let path = playlists_file_path(app_data_dir);
    let raw = match fs::read(&path) {
        Ok(raw) => raw,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return Ok(VkPlaylistsDocument::empty());
        }
        Err(error) => return Err(VkPlaylistStoreError::Io(error.to_string())),
    };
    let document = serde_json::from_slice::<VkPlaylistsDocument>(&raw).map_err(|error| {
        VkPlaylistStoreError::Corrupted {
            path: path.to_string_lossy().to_string(),
            error: error.to_string(),
        }
    })?;
    if document.schema_version != VK_PLAYLISTS_SCHEMA_VERSION {
        return Err(VkPlaylistStoreError::UnsupportedSchema {
            path: path.to_string_lossy().to_string(),
            version: document.schema_version,
        });
    }
    if document.provider_id != VK_PROVIDER_ID {
        return Err(VkPlaylistStoreError::WrongProvider {
            provider_id: document.provider_id,
        });
    }
    Ok(document)
}

pub fn save(
    app_data_dir: &Path,
    document: &VkPlaylistsDocument,
) -> Result<(), VkPlaylistStoreError> {
    fs::create_dir_all(app_data_dir)
        .map_err(|error| VkPlaylistStoreError::Io(error.to_string()))?;
    let payload = serde_json::to_vec_pretty(document)
        .map_err(|error| VkPlaylistStoreError::Io(error.to_string()))?;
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
    write_result.map_err(|error| VkPlaylistStoreError::Io(error.to_string()))
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct VkPlaylistsSyncOutcome {
    pub added: usize,
    pub updated: usize,
    pub missing: usize,
    pub total_reported: Option<u64>,
    pub returned_count: u64,
    pub partial: bool,
    pub cancelled: bool,
    pub error: Option<String>,
    pub document: VkPlaylistsDocument,
}

pub fn merge_playlists(
    document: &VkPlaylistsDocument,
    fetched: &[VkPlaylistInfo],
    current_user_id: Option<i64>,
    complete: bool,
    cancelled: bool,
    error: Option<&str>,
    reported_total: Option<u64>,
    returned_count: u64,
    now_ms: u64,
) -> VkPlaylistsSyncOutcome {
    let mut by_id: HashMap<String, VkPlaylist> = document
        .playlists
        .iter()
        .cloned()
        .map(|playlist| (playlist.id.clone(), playlist))
        .collect();
    let mut seen: HashSet<String> = HashSet::new();
    let mut added = 0usize;
    let mut updated = 0usize;
    for info in fetched {
        let key = format!("{VK_PROVIDER_ID}:{}:{}", info.owner_id, info.playlist_id);
        if !seen.insert(key.clone()) {
            continue;
        }
        if let Some(existing) = by_id.get_mut(&key) {
            existing.update_info(info, current_user_id, now_ms);
            updated += 1;
        } else {
            by_id.insert(key, VkPlaylist::from_info(info, current_user_id, now_ms));
            added += 1;
        }
    }
    let clean_complete = complete && !cancelled && error.is_none();
    let mut missing = 0usize;
    if clean_complete {
        for playlist in by_id.values_mut() {
            if !seen.contains(&playlist.id) && playlist.available {
                playlist.available = false;
                playlist.synced_at_ms = now_ms;
                missing += 1;
            }
        }
    }
    let partial = !clean_complete
        || reported_total
            .map(|total| returned_count < total)
            .unwrap_or(false);
    let mut sync = document.sync.clone();
    sync.last_sync_ms = Some(now_ms);
    sync.last_status = if cancelled {
        "cancelled".to_string()
    } else if error.is_some() {
        "error".to_string()
    } else if partial {
        "partial".to_string()
    } else {
        "success".to_string()
    };
    sync.last_error = error.map(str::to_string);
    sync.reported_total = reported_total;
    sync.returned_count = returned_count;
    sync.partial = partial;
    if clean_complete {
        sync.last_successful_sync_ms = Some(now_ms);
    }
    VkPlaylistsSyncOutcome {
        added,
        updated,
        missing,
        total_reported: reported_total,
        returned_count,
        partial,
        cancelled,
        error: error.map(str::to_string),
        document: VkPlaylistsDocument {
            schema_version: VK_PLAYLISTS_SCHEMA_VERSION,
            provider_id: VK_PROVIDER_ID.to_string(),
            playlists: by_id.into_values().collect(),
            sync,
        },
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct VkPlaylistTracksOutcome {
    pub playlist_id: String,
    pub track_count: usize,
    pub skipped: usize,
    pub partial: bool,
    pub error: Option<String>,
    pub document: VkPlaylistsDocument,
}

pub fn apply_playlist_tracks(
    document: &VkPlaylistsDocument,
    owner_id: i64,
    playlist_id: i64,
    items: &[VkImportTrack],
    complete: bool,
    error: Option<&str>,
    skipped: usize,
    now_ms: u64,
) -> Result<VkPlaylistTracksOutcome, String> {
    let key = format!("{VK_PROVIDER_ID}:{owner_id}:{playlist_id}");
    let mut playlists = document.playlists.clone();
    let Some(index) = playlists.iter().position(|playlist| playlist.id == key) else {
        return Err("VK playlist was not found in the synced playlist list".to_string());
    };
    let partial = !complete || error.is_some();
    if complete && error.is_none() {
        let playlist = &mut playlists[index];
        let tracks: Vec<VkPlaylistTrack> = items
            .iter()
            .map(|item| playlist_track_from_vk(&item.track, item.position, &key))
            .collect();
        playlist.track_count = tracks.len() as u64;
        playlist.tracks = tracks;
        playlist.tracks_synced_at_ms = Some(now_ms);
        playlist.tracks_complete = true;
    }
    Ok(VkPlaylistTracksOutcome {
        playlist_id: key,
        track_count: playlists[index].tracks.len(),
        skipped,
        partial,
        error: error.map(str::to_string),
        document: VkPlaylistsDocument {
            schema_version: VK_PLAYLISTS_SCHEMA_VERSION,
            provider_id: VK_PROVIDER_ID.to_string(),
            playlists,
            sync: document.sync.clone(),
        },
    })
}

pub fn set_playlist_tracks(
    document: &VkPlaylistsDocument,
    owner_id: i64,
    playlist_id: i64,
    tracks: Vec<VkPlaylistTrack>,
    now_ms: u64,
) -> Result<VkPlaylistsDocument, String> {
    let key = format!("{VK_PROVIDER_ID}:{owner_id}:{playlist_id}");
    let mut playlists = document.playlists.clone();
    let Some(playlist) = playlists.iter_mut().find(|playlist| playlist.id == key) else {
        return Err("VK playlist was not found".to_string());
    };
    let mut normalized = Vec::with_capacity(tracks.len());
    for (position, mut track) in tracks.into_iter().enumerate() {
        track.position = position as u64;
        track.entry_id = format!(
            "{key}:{position}:{}:{}",
            track.track_ref.owner_id, track.track_ref.audio_id
        );
        normalized.push(track);
    }
    playlist.tracks = normalized;
    playlist.track_count = playlist.tracks.len() as u64;
    playlist.tracks_synced_at_ms = Some(now_ms);
    playlist.tracks_complete = true;
    Ok(VkPlaylistsDocument {
        schema_version: VK_PLAYLISTS_SCHEMA_VERSION,
        provider_id: VK_PROVIDER_ID.to_string(),
        playlists,
        sync: document.sync.clone(),
    })
}

pub fn apply_created_playlist(
    document: &VkPlaylistsDocument,
    info: &VkPlaylistInfo,
    current_user_id: Option<i64>,
    now_ms: u64,
) -> VkPlaylistsDocument {
    let key = format!("{VK_PROVIDER_ID}:{}:{}", info.owner_id, info.playlist_id);
    let mut playlists = document.playlists.clone();
    if let Some(existing) = playlists.iter_mut().find(|playlist| playlist.id == key) {
        // Update metadata while preserving already loaded tracks.
        let mut refreshed = VkPlaylist::from_info(info, current_user_id, now_ms);
        refreshed.added_at_ms = existing.added_at_ms;
        refreshed.tracks = existing.tracks.clone();
        refreshed.tracks_synced_at_ms = existing.tracks_synced_at_ms;
        refreshed.tracks_complete = existing.tracks_complete;
        *existing = refreshed;
    } else {
        playlists.push(VkPlaylist::from_info(info, current_user_id, now_ms));
    }
    VkPlaylistsDocument {
        schema_version: VK_PLAYLISTS_SCHEMA_VERSION,
        provider_id: VK_PROVIDER_ID.to_string(),
        playlists,
        sync: document.sync.clone(),
    }
}

pub fn apply_playlist_meta(
    document: &VkPlaylistsDocument,
    owner_id: i64,
    playlist_id: i64,
    title: &str,
    description: Option<&str>,
    now_ms: u64,
) -> Result<VkPlaylistsDocument, String> {
    let key = format!("{VK_PROVIDER_ID}:{owner_id}:{playlist_id}");
    let mut playlists = document.playlists.clone();
    let Some(playlist) = playlists.iter_mut().find(|playlist| playlist.id == key) else {
        return Err("VK playlist was not found".to_string());
    };
    playlist.title = title.to_string();
    playlist.description = description
        .map(str::trim)
        .filter(|text| !text.is_empty())
        .map(str::to_string);
    playlist.synced_at_ms = now_ms;
    Ok(VkPlaylistsDocument {
        schema_version: VK_PLAYLISTS_SCHEMA_VERSION,
        provider_id: VK_PROVIDER_ID.to_string(),
        playlists,
        sync: document.sync.clone(),
    })
}

pub fn apply_deleted_playlist(
    document: &VkPlaylistsDocument,
    owner_id: i64,
    playlist_id: i64,
) -> VkPlaylistsDocument {
    let key = format!("{VK_PROVIDER_ID}:{owner_id}:{playlist_id}");
    VkPlaylistsDocument {
        schema_version: VK_PLAYLISTS_SCHEMA_VERSION,
        provider_id: VK_PROVIDER_ID.to_string(),
        playlists: document
            .playlists
            .iter()
            .filter(|playlist| playlist.id != key)
            .cloned()
            .collect(),
        sync: document.sync.clone(),
    }
}
