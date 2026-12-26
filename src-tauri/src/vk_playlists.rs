//! VK playlists orchestration + in-memory operation guard.

use std::path::PathBuf;
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};

use crate::vk::{VkPlaylistInfo, VkProvider};
use crate::vk_library_store::VkImportTrack;
use crate::vk_playlist_store::VkPlaylistStore;

pub const VK_PLAYLISTS_PAGE_SIZE: u32 = 100;
const MAX_PLAYLIST_PAGES: u32 = 50;
const MAX_PLAYLIST_TRACK_PAGES: u32 = 500;

#[derive(Debug, Clone)]
pub struct VkPlaylistsFetch {
    pub items: Vec<VkPlaylistInfo>,
    pub reported_total: Option<u64>,
    pub returned_count: u64,
    pub pages: u32,
    pub skipped: usize,
    pub complete: bool,
    pub cancelled: bool,
    pub error: Option<String>,
}

pub async fn fetch_all_playlists(
    provider: &VkProvider,
    owner_id: i64,
    cancel: &AtomicBool,
) -> VkPlaylistsFetch {
    let mut items = Vec::new();
    let mut reported_total = None;
    let mut returned_count = 0u64;
    let mut pages = 0u32;
    let mut skipped = 0usize;
    let mut offset = 0u32;
    let mut complete = false;
    let mut cancelled = false;
    let mut error = None;
    loop {
        if cancel.load(Ordering::SeqCst) {
            cancelled = true;
            break;
        }
        if pages >= MAX_PLAYLIST_PAGES {
            error = Some("VK playlists page limit reached".to_string());
            break;
        }
        match provider
            .playlists_page(owner_id, offset, VK_PLAYLISTS_PAGE_SIZE)
            .await
        {
            Ok(page) => {
                if page.total.is_some() {
                    reported_total = page.total;
                }
                skipped += page.skipped;
                let page_len = page.playlists.len();
                returned_count += page_len as u64;
                items.extend(page.playlists);
                pages += 1;
                let next_offset = offset.saturating_add(VK_PLAYLISTS_PAGE_SIZE);
                let reached_end = page_len == 0
                    || reported_total
                        .map(|total| u64::from(next_offset) >= total)
                        .unwrap_or(false);
                offset = next_offset;
                if reached_end {
                    complete = true;
                    break;
                }
            }
            Err(fetch_error) => {
                error = Some(fetch_error.to_string());
                break;
            }
        }
    }
    if cancel.load(Ordering::SeqCst) {
        cancelled = true;
    }
    VkPlaylistsFetch {
        items,
        reported_total,
        returned_count,
        pages,
        skipped,
        complete: complete && !cancelled && error.is_none(),
        cancelled,
        error,
    }
}

#[derive(Debug, Clone)]
pub struct VkPlaylistTracksFetch {
    pub items: Vec<VkImportTrack>,
    pub reported_total: Option<u64>,
    pub returned_count: u64,
    pub pages: u32,
    pub skipped: usize,
    pub complete: bool,
    pub error: Option<String>,
}

pub async fn fetch_playlist_tracks(
    provider: &VkProvider,
    owner_id: i64,
    playlist_id: i64,
    cancel: &AtomicBool,
) -> VkPlaylistTracksFetch {
    let mut items = Vec::new();
    let mut reported_total = None;
    let mut returned_count = 0u64;
    let mut pages = 0u32;
    let mut skipped = 0usize;
    let mut offset = 0u32;
    let mut complete = false;
    let mut error = None;
    loop {
        if cancel.load(Ordering::SeqCst) {
            break;
        }
        if pages >= MAX_PLAYLIST_TRACK_PAGES {
            error = Some("VK playlist tracks page limit reached".to_string());
            break;
        }
        match provider
            .playlist_tracks_page(owner_id, playlist_id, offset, VK_PLAYLISTS_PAGE_SIZE)
            .await
        {
            Ok(page) => {
                if page.total.is_some() {
                    reported_total = page.total;
                }
                skipped += page.skipped;
                let page_len = page.tracks.len();
                for (index, track) in page.tracks.into_iter().enumerate() {
                    items.push(VkImportTrack {
                        position: u64::from(offset) + index as u64,
                        track,
                    });
                }
                returned_count += page_len as u64;
                pages += 1;
                let next_offset = offset.saturating_add(VK_PLAYLISTS_PAGE_SIZE);
                let reached_end = page_len == 0
                    || reported_total
                        .map(|total| u64::from(next_offset) >= total)
                        .unwrap_or(false);
                offset = next_offset;
                if reached_end {
                    complete = true;
                    break;
                }
            }
            Err(fetch_error) => {
                error = Some(fetch_error.to_string());
                break;
            }
        }
    }
    VkPlaylistTracksFetch {
        items,
        reported_total,
        returned_count,
        pages,
        skipped,
        complete: complete && error.is_none(),
        error,
    }
}

pub struct VkPlaylistState {
    pub store: VkPlaylistStore,
    active_op: Mutex<Option<String>>,
}

impl VkPlaylistState {
    pub fn new(root: PathBuf) -> Self {
        Self {
            store: VkPlaylistStore::new(root),
            active_op: Mutex::new(None),
        }
    }

    pub fn begin_op(&self, label: &str) -> Result<(), String> {
        let mut active = self
            .active_op
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if active.is_some() {
            return Err("Операция с VK-плейлистами уже выполняется".to_string());
        }
        *active = Some(label.to_string());
        Ok(())
    }

    pub fn finish_op(&self) {
        *self
            .active_op
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = None;
    }
}
