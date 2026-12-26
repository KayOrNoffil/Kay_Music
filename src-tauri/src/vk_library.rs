//! VK library import orchestration (Phase 1, read-only).
//!
//! Fetches the user's personal VK audio library page by page via the existing
//! authorized `VkProvider`, normalizes records, reports safe progress, and
//! supports cancellation. No mutating VK methods are called, and the fetch
//! stage never touches local KAY libraries or playlists.

use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use serde::Serialize;

use crate::vk::VkProvider;
use crate::vk_library_store::{VkImportTrack, VkLibraryStore};

pub const VK_LIBRARY_PROGRESS_EVENT: &str = "vk-library-import-progress";
pub const VK_LIBRARY_PAGE_SIZE: u32 = 100;
const MAX_LIBRARY_PAGES: u32 = 1000;

#[derive(Debug, Clone, Serialize)]
pub struct VkImportProgress {
    pub fetched: usize,
    pub total: Option<u64>,
    pub page: u32,
    pub done: bool,
    pub cancelled: bool,
}

#[derive(Debug, Clone)]
pub struct VkImportFetch {
    pub items: Vec<VkImportTrack>,
    pub reported_total: Option<u64>,
    pub returned_count: u64,
    pub pages: u32,
    pub skipped: usize,
    pub complete: bool,
    pub cancelled: bool,
    pub error: Option<String>,
}

impl VkImportFetch {
    pub fn failed(error: String) -> Self {
        Self {
            items: Vec::new(),
            reported_total: None,
            returned_count: 0,
            pages: 0,
            skipped: 0,
            complete: false,
            cancelled: false,
            error: Some(error),
        }
    }
}

pub async fn fetch_library(
    provider: &VkProvider,
    cancel: &AtomicBool,
    mut on_progress: impl FnMut(VkImportProgress),
) -> VkImportFetch {
    let mut items: Vec<VkImportTrack> = Vec::new();
    let mut reported_total: Option<u64> = None;
    let mut returned_count: u64 = 0;
    let mut skipped: usize = 0;
    let mut pages: u32 = 0;
    let mut offset: u32 = 0;
    let mut complete = false;
    let mut cancelled = false;
    let mut error: Option<String> = None;

    loop {
        if cancel.load(Ordering::SeqCst) {
            cancelled = true;
            break;
        }
        if pages >= MAX_LIBRARY_PAGES {
            error = Some("VK library import page limit reached".to_string());
            break;
        }
        match provider.library_page(offset, VK_LIBRARY_PAGE_SIZE).await {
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
                let next_offset = offset.saturating_add(VK_LIBRARY_PAGE_SIZE);
                let reached_end = page_len == 0
                    || reported_total
                        .map(|total| u64::from(next_offset) >= total)
                        .unwrap_or(false);
                offset = next_offset;
                if reached_end {
                    complete = true;
                    break;
                }
                if cancel.load(Ordering::SeqCst) {
                    cancelled = true;
                    break;
                }
                on_progress(VkImportProgress {
                    fetched: items.len(),
                    total: reported_total,
                    page: pages,
                    done: false,
                    cancelled: false,
                });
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
    let clean_complete = complete && !cancelled && error.is_none();
    on_progress(VkImportProgress {
        fetched: items.len(),
        total: reported_total,
        page: pages,
        done: true,
        cancelled,
    });

    VkImportFetch {
        items,
        reported_total,
        returned_count,
        pages,
        skipped,
        complete: clean_complete,
        cancelled,
        error,
    }
}

struct ActiveImport {
    id: u64,
    cancel: Arc<AtomicBool>,
}

pub struct ImportToken {
    pub id: u64,
    pub cancel: Arc<AtomicBool>,
}

pub struct VkLibraryState {
    pub store: VkLibraryStore,
    active: Mutex<Option<ActiveImport>>,
    active_actions: Mutex<HashSet<String>>,
    next_id: AtomicU64,
}

impl VkLibraryState {
    pub fn new(root: PathBuf) -> Self {
        Self {
            store: VkLibraryStore::new(root),
            active: Mutex::new(None),
            active_actions: Mutex::new(HashSet::new()),
            next_id: AtomicU64::new(1),
        }
    }

    fn lock_active(&self) -> std::sync::MutexGuard<'_, Option<ActiveImport>> {
        self.active
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn lock_actions(&self) -> std::sync::MutexGuard<'_, HashSet<String>> {
        self.active_actions
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    pub fn begin_import(&self) -> Result<ImportToken, String> {
        let mut active = self.lock_active();
        if active.is_some() {
            return Err("Импорт библиотеки VK уже выполняется".to_string());
        }
        if !self.lock_actions().is_empty() {
            return Err("Дождитесь завершения операции с треком VK".to_string());
        }
        let id = self.next_id.fetch_add(1, Ordering::SeqCst);
        let cancel = Arc::new(AtomicBool::new(false));
        *active = Some(ActiveImport {
            id,
            cancel: Arc::clone(&cancel),
        });
        Ok(ImportToken { id, cancel })
    }

    pub fn finish_import(&self, id: u64) {
        let mut active = self.lock_active();
        if active.as_ref().map(|import| import.id) == Some(id) {
            *active = None;
        }
    }

    pub fn cancel_active(&self) -> bool {
        let active = self.lock_active();
        if let Some(import) = active.as_ref() {
            import.cancel.store(true, Ordering::SeqCst);
            true
        } else {
            false
        }
    }

    pub fn begin_action(&self, key: &str) -> Result<(), String> {
        if self.lock_active().is_some() {
            return Err("Дождитесь окончания синхронизации VK".to_string());
        }
        let mut actions = self.lock_actions();
        if actions.contains(key) {
            return Err("Операция с этим треком уже выполняется".to_string());
        }
        actions.insert(key.to_string());
        Ok(())
    }

    pub fn finish_action(&self, key: &str) {
        self.lock_actions().remove(key);
    }
}
