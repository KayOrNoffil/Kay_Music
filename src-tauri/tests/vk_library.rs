//! VK Library Import (Phase 1): mocked pagination/import/storage tests and
//! imported-track playback through the existing Player Core.

use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use async_trait::async_trait;
use serde_json::{Value, json};

use kay_shell_lib::audio_frame::{AudioFrame, AudioFrameSource, PlaybackStatus};
use kay_shell_lib::emitter::EventSink;
use kay_shell_lib::gst_pipeline::{AudioSinkKind, GstPipeline};
use kay_shell_lib::playback_service::{PipelineFactory, PlaybackService};
use kay_shell_lib::playback_source::PlaybackSource;
use kay_shell_lib::vk::{
    StreamProbe, VkApi, VkError, VkProvider, VkSessionProvider, VkTrack, parse_audio_item,
    parse_audio_page, remote_uri_source_from_resolved,
};
use kay_shell_lib::vk_library::{
    VK_LIBRARY_PAGE_SIZE, VkImportFetch, VkLibraryState, fetch_library,
};
use kay_shell_lib::vk_library_store::{
    VkImportInput, VkLibraryDocument, VkLibraryTrack, apply_import, library_file_path, load, save,
};

struct MockSession {
    tokens: Mutex<VecDeque<Result<String, VkError>>>,
    current: Mutex<Option<Result<String, VkError>>>,
    force_calls: Mutex<Vec<bool>>,
}

impl MockSession {
    fn new(tokens: Vec<Result<String, VkError>>) -> Arc<Self> {
        Arc::new(Self {
            tokens: Mutex::new(VecDeque::from(tokens)),
            current: Mutex::new(None),
            force_calls: Mutex::new(Vec::new()),
        })
    }

    fn force_calls(&self) -> Vec<bool> {
        self.force_calls.lock().unwrap().clone()
    }
}

#[async_trait]
impl VkSessionProvider for MockSession {
    async fn token(&self, force_refresh: bool) -> Result<String, VkError> {
        self.force_calls.lock().unwrap().push(force_refresh);
        if !force_refresh {
            if let Some(current) = self.current.lock().unwrap().clone() {
                return current;
            }
        }
        let next = self
            .tokens
            .lock()
            .unwrap()
            .pop_front()
            .unwrap_or(Err(VkError::NotConnected));
        *self.current.lock().unwrap() = Some(next.clone());
        next
    }
}

struct MockApi {
    library: Mutex<VecDeque<Result<Value, VkError>>>,
    by_id: Mutex<VecDeque<Result<Option<Value>, VkError>>>,
    probe: Mutex<VecDeque<Result<StreamProbe, VkError>>>,
    library_calls: Mutex<Vec<(u32, u32)>>,
}

impl MockApi {
    fn new() -> Arc<Self> {
        Arc::new(Self {
            library: Mutex::new(VecDeque::new()),
            by_id: Mutex::new(VecDeque::new()),
            probe: Mutex::new(VecDeque::new()),
            library_calls: Mutex::new(Vec::new()),
        })
    }

    fn push_library(&self, result: Result<Value, VkError>) {
        self.library.lock().unwrap().push_back(result);
    }

    fn push_by_id(&self, result: Result<Option<Value>, VkError>) {
        self.by_id.lock().unwrap().push_back(result);
    }

    fn push_probe(&self, result: Result<StreamProbe, VkError>) {
        self.probe.lock().unwrap().push_back(result);
    }

    fn library_calls(&self) -> Vec<(u32, u32)> {
        self.library_calls.lock().unwrap().clone()
    }
}

#[async_trait]
impl VkApi for MockApi {
    async fn audio_search(
        &self,
        _access_token: &str,
        _query: &str,
        _offset: u32,
    ) -> Result<Value, VkError> {
        Err(VkError::UnexpectedResponse)
    }

    async fn audio_get_by_id(
        &self,
        _access_token: &str,
        _owner_id: i64,
        _audio_id: i64,
    ) -> Result<Option<Value>, VkError> {
        self.by_id.lock().unwrap().pop_front().unwrap_or(Ok(None))
    }

    async fn audio_get_page(
        &self,
        _access_token: &str,
        offset: u32,
        count: u32,
    ) -> Result<Value, VkError> {
        self.library_calls.lock().unwrap().push((offset, count));
        self.library
            .lock()
            .unwrap()
            .pop_front()
            .unwrap_or(Err(VkError::UnexpectedResponse))
    }

    async fn probe_stream(&self, _url: &str) -> Result<StreamProbe, VkError> {
        self.probe
            .lock()
            .unwrap()
            .pop_front()
            .unwrap_or(Err(VkError::StreamUnavailable))
    }
}

fn provider(
    api: Arc<MockApi>,
    tokens: Vec<Result<String, VkError>>,
) -> (VkProvider, Arc<MockSession>) {
    let session = MockSession::new(tokens);
    (VkProvider::new(api, session.clone()), session)
}

fn fixture_dir(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("kay-vk-lib-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).expect("mkdir");
    dir
}

fn audio_json(owner_id: i64, id: i64, title: &str, url: Option<&str>) -> Value {
    let mut item = json!({
        "id": id,
        "owner_id": owner_id,
        "title": title,
        "artist": "Artist",
        "duration": 123,
        "thumb": {"photo_300": "https://img.example/cover.jpg"},
    });
    if let Some(url) = url {
        item["url"] = Value::String(url.to_string());
    }
    item
}

fn page_json(total: u64, items: Vec<Value>) -> Value {
    json!({"count": total, "items": items})
}

fn track_from_json(owner_id: i64, id: i64, title: &str, url: Option<&str>) -> VkTrack {
    parse_audio_item(&audio_json(owner_id, id, title, url)).expect("track fixture")
}

fn input<'a>(
    items: &'a [kay_shell_lib::vk_library_store::VkImportTrack],
    complete: bool,
    cancelled: bool,
    error: Option<&'a str>,
    total: Option<u64>,
) -> VkImportInput<'a> {
    VkImportInput {
        items,
        complete,
        cancelled,
        error,
        reported_total: total,
        returned_count: items.len() as u64,
        pages: 1,
        invalid_skipped: 0,
    }
}

#[test]
fn normalization_and_stable_identity() {
    let track = track_from_json(
        222,
        333,
        "Отличное название",
        Some("https://psv4.vkuseraudio.ru/secret/file.mp3?siren=1"),
    );
    let stored = VkLibraryTrack::from_vk(&track, 1000, Some(4));
    assert_eq!(stored.provider_id, "vk");
    assert_eq!(stored.id, "vk:222:333");
    assert_eq!(stored.track_ref.owner_id, 222);
    assert_eq!(stored.track_ref.audio_id, 333);
    assert_eq!(stored.title, "Отличное название");
    assert_eq!(stored.artist.as_deref(), Some("Artist"));
    assert_eq!(stored.duration_sec, Some(123));
    assert_eq!(
        stored.artwork_url.as_deref(),
        Some("https://img.example/cover.jpg")
    );
    assert!(stored.can_resolve_stream);
    assert!(stored.available);
    assert_eq!(stored.position, Some(4));
    assert_eq!(stored.added_at_ms, 1000);

    let minimal = track_from_json(999, 1, "No metadata", None);
    let stored_min = VkLibraryTrack::from_vk(&minimal, 5, None);
    // parse fixture supplies artist/thumb; test missing fields directly.
    let missing = parse_audio_item(&json!({
        "id": 2, "owner_id": 999, "title": "Minimal"
    }))
    .unwrap();
    let stored_missing = VkLibraryTrack::from_vk(&missing, 5, None);
    assert_eq!(stored_missing.artist, None);
    assert!(stored_missing.artists.is_empty());
    assert_eq!(stored_missing.album, None);
    assert_eq!(stored_missing.artwork_url, None);
    assert!(!stored_missing.can_resolve_stream);
    assert!(!stored_missing.available);
    assert!(stored_min.id.starts_with("vk:"));
}

#[test]
fn deduplicates_same_id_and_keeps_same_title_different_tracks() {
    let existing = VkLibraryDocument::empty();
    let t1 = track_from_json(
        1,
        10,
        "Same Title",
        Some("https://psv4.vkuseraudio.ru/a/1.mp3"),
    );
    let t2 = track_from_json(
        1,
        11,
        "Same Title",
        Some("https://psv4.vkuseraudio.ru/a/2.mp3"),
    );
    let t1_dup = track_from_json(
        1,
        10,
        "Same Title Updated",
        Some("https://psv4.vkuseraudio.ru/a/3.mp3"),
    );
    let items = vec![
        kay_shell_lib::vk_library_store::VkImportTrack {
            position: 0,
            track: t1,
        },
        kay_shell_lib::vk_library_store::VkImportTrack {
            position: 1,
            track: t2,
        },
        kay_shell_lib::vk_library_store::VkImportTrack {
            position: 2,
            track: t1_dup,
        },
    ];
    let outcome = apply_import(&existing, &input(&items, true, false, None, Some(3)), 1000);
    assert_eq!(outcome.added, 2);
    assert_eq!(outcome.duplicates_skipped, 1);
    assert_eq!(outcome.document.tracks.len(), 2);
    let ids: Vec<&str> = outcome
        .document
        .tracks
        .iter()
        .map(|t| t.id.as_str())
        .collect();
    assert!(ids.contains(&"vk:1:10"));
    assert!(ids.contains(&"vk:1:11"));
    assert_eq!(outcome.document.tracks.len(), 2);
}

#[test]
fn preserves_local_library_and_playlists_separate_files() {
    let dir = fixture_dir("isolation");
    let local_library = b"{\"schema_version\":1,\"folders\":[],\"tracks\":[{\"local\":true}]}";
    let local_playlists = b"{\"schema_version\":1,\"playlists\":[{\"name\":\"My List\"}]}";
    std::fs::write(dir.join("library.json"), local_library).unwrap();
    std::fs::write(dir.join("playlists.json"), local_playlists).unwrap();

    let existing = VkLibraryDocument::empty();
    let track = track_from_json(
        5,
        6,
        "VK Track",
        Some("https://psv4.vkuseraudio.ru/a/x.mp3"),
    );
    let items = vec![kay_shell_lib::vk_library_store::VkImportTrack { position: 0, track }];
    let outcome = apply_import(&existing, &input(&items, true, false, None, Some(1)), 1000);
    save(&dir, &outcome.document).expect("save VK library");
    assert_eq!(
        std::fs::read(dir.join("library.json")).unwrap(),
        local_library
    );
    assert_eq!(
        std::fs::read(dir.join("playlists.json")).unwrap(),
        local_playlists
    );
    assert!(library_file_path(&dir).exists());
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn persistence_roundtrip_and_no_stream_url_or_secrets_in_storage() {
    let dir = fixture_dir("persist");
    let existing = VkLibraryDocument::empty();
    let stream_url = "https://psv4.vkuseraudio.ru/secret-path/file.mp3?siren=SECRET_SIREN";
    let track = track_from_json(42, 77, "Stored", Some(stream_url));
    let items = vec![kay_shell_lib::vk_library_store::VkImportTrack { position: 0, track }];
    let outcome = apply_import(&existing, &input(&items, true, false, None, Some(1)), 1000);
    save(&dir, &outcome.document).expect("save");
    let raw = std::fs::read_to_string(library_file_path(&dir)).unwrap();
    assert!(!raw.contains("vkuseraudio"));
    assert!(!raw.contains("SECRET_SIREN"));
    assert!(!raw.contains("access_token"));
    assert!(!raw.contains("remixsid"));
    assert!(!raw.contains("\"url\""));
    let loaded = load(&dir).expect("load");
    assert_eq!(loaded, outcome.document);
    assert_eq!(loaded.tracks[0].id, "vk:42:77");
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn reimport_updates_adds_and_never_duplicates() {
    let existing = VkLibraryDocument::empty();
    let t1 = track_from_json(1, 10, "One", Some("https://psv4.vkuseraudio.ru/a/1.mp3"));
    let t2 = track_from_json(1, 11, "Two", Some("https://psv4.vkuseraudio.ru/a/2.mp3"));
    let items1 = vec![
        kay_shell_lib::vk_library_store::VkImportTrack {
            position: 0,
            track: t1,
        },
        kay_shell_lib::vk_library_store::VkImportTrack {
            position: 1,
            track: t2,
        },
    ];
    let first = apply_import(&existing, &input(&items1, true, false, None, Some(2)), 1000);
    assert_eq!(first.added, 2);
    let added_at = first.document.tracks[0].added_at_ms;

    let t1_updated = track_from_json(
        1,
        10,
        "One Updated",
        Some("https://psv4.vkuseraudio.ru/a/new.mp3"),
    );
    let t3 = track_from_json(1, 12, "Three", Some("https://psv4.vkuseraudio.ru/a/3.mp3"));
    let items2 = vec![
        kay_shell_lib::vk_library_store::VkImportTrack {
            position: 0,
            track: t1_updated,
        },
        kay_shell_lib::vk_library_store::VkImportTrack {
            position: 1,
            track: t3,
        },
    ];
    let second = apply_import(
        &first.document,
        &input(&items2, true, false, None, Some(3)),
        2000,
    );
    assert_eq!(second.added, 1);
    assert_eq!(second.updated, 1);
    assert_eq!(second.document.tracks.len(), 3);
    let one = second
        .document
        .tracks
        .iter()
        .find(|t| t.id == "vk:1:10")
        .unwrap();
    assert_eq!(one.title, "One Updated");
    assert_eq!(one.added_at_ms, added_at);
    assert_eq!(one.updated_at_ms, 2000);
    // t2 was not returned by the complete scan: kept, marked unavailable, never deleted.
    let two = second
        .document
        .tracks
        .iter()
        .find(|t| t.id == "vk:1:11")
        .unwrap();
    assert!(!two.available);
    assert_eq!(two.missing_since_ms, Some(2000));
    assert_eq!(second.missing_marked, 1);
    assert_eq!(second.document.sync.last_status, "partial");
    assert_eq!(second.document.sync.last_successful_import_ms, Some(2000));
    assert!(second.document.sync.partial);
}

#[test]
fn missing_tracks_are_not_marked_on_partial_error_or_cancel() {
    let existing = VkLibraryDocument::empty();
    let t1 = track_from_json(2, 1, "Keep", Some("https://psv4.vkuseraudio.ru/a/1.mp3"));
    let t2 = track_from_json(2, 2, "Other", Some("https://psv4.vkuseraudio.ru/a/2.mp3"));
    let first_items = vec![
        kay_shell_lib::vk_library_store::VkImportTrack {
            position: 0,
            track: t1,
        },
        kay_shell_lib::vk_library_store::VkImportTrack {
            position: 1,
            track: t2,
        },
    ];
    let first = apply_import(
        &existing,
        &input(&first_items, true, false, None, Some(2)),
        1000,
    );

    let t3 = track_from_json(2, 3, "Partial", Some("https://psv4.vkuseraudio.ru/a/3.mp3"));
    let partial_items = vec![kay_shell_lib::vk_library_store::VkImportTrack {
        position: 0,
        track: t3,
    }];
    let partial = apply_import(
        &first.document,
        &input(
            &partial_items,
            false,
            false,
            Some("VK API rate limit or flood control"),
            Some(2),
        ),
        2000,
    );
    assert!(partial.partial);
    assert_eq!(
        partial.error.as_deref(),
        Some("VK API rate limit or flood control")
    );
    assert_eq!(partial.document.tracks.len(), 3);
    assert_eq!(partial.document.sync.last_status, "error");
    assert_eq!(partial.document.sync.last_successful_import_ms, Some(1000));
    for id in ["vk:2:1", "vk:2:2"] {
        let track = partial.document.tracks.iter().find(|t| t.id == id).unwrap();
        assert!(track.available);
        assert_eq!(track.missing_since_ms, None);
    }

    let cancelled_items = vec![kay_shell_lib::vk_library_store::VkImportTrack {
        position: 0,
        track: track_from_json(
            2,
            4,
            "Cancelled",
            Some("https://psv4.vkuseraudio.ru/a/4.mp3"),
        ),
    }];
    let cancelled = apply_import(
        &partial.document,
        &input(&cancelled_items, false, true, None, Some(4)),
        3000,
    );
    assert!(cancelled.cancelled);
    assert_eq!(cancelled.document.sync.last_status, "cancelled");
    assert_eq!(
        cancelled.document.sync.last_successful_import_ms,
        Some(1000)
    );
    let keep = cancelled
        .document
        .tracks
        .iter()
        .find(|t| t.id == "vk:2:1")
        .unwrap();
    assert!(keep.available);
}

#[tokio::test]
async fn fetch_library_paginates_and_handles_large_mock_library() {
    let api = MockApi::new();
    let total = 1250u64;
    let mut offset = 0u64;
    while offset < total {
        let count = ((total - offset) as usize).min(VK_LIBRARY_PAGE_SIZE as usize);
        let items: Vec<Value> = (0..count)
            .map(|index| {
                let id = offset as i64 + index as i64 + 1;
                audio_json(
                    10,
                    id,
                    &format!("Track {id}"),
                    Some("https://psv4.vkuseraudio.ru/a/x.mp3"),
                )
            })
            .collect();
        api.push_library(Ok(page_json(total, items)));
        offset += VK_LIBRARY_PAGE_SIZE as u64;
    }
    let (provider, _session) = provider(api.clone(), vec![Ok("tok".to_string())]);
    let cancel = AtomicBool::new(false);
    let mut progress_pages = Vec::new();
    let fetch = fetch_library(&provider, &cancel, |progress| {
        progress_pages.push((progress.page, progress.fetched, progress.done));
    })
    .await;
    assert!(fetch.complete);
    assert!(!fetch.cancelled);
    assert_eq!(fetch.error, None);
    assert_eq!(fetch.reported_total, Some(total));
    assert_eq!(fetch.returned_count, total);
    assert_eq!(fetch.items.len() as u64, total);
    assert_eq!(fetch.pages, 13);
    let calls = api.library_calls();
    assert_eq!(calls[0], (0, VK_LIBRARY_PAGE_SIZE));
    assert_eq!(calls[1], (100, VK_LIBRARY_PAGE_SIZE));
    assert_eq!(calls[2], (200, VK_LIBRARY_PAGE_SIZE));
    assert_eq!(*calls.last().unwrap(), (1200, VK_LIBRARY_PAGE_SIZE));
    assert_eq!(fetch.items[0].position, 0);
    assert_eq!(fetch.items[0].track.id, "10:1");
    assert_eq!(fetch.items[1249].position, 1249);
    assert_eq!(fetch.items[1249].track.id, "10:1250");
    assert!(!progress_pages.is_empty());
    assert_eq!(progress_pages.last().unwrap().2, true);

    let outcome = apply_import(
        &VkLibraryDocument::empty(),
        &input(
            &fetch.items,
            fetch.complete,
            fetch.cancelled,
            fetch.error.as_deref(),
            fetch.reported_total,
        ),
        5000,
    );
    assert_eq!(outcome.added, 1250);
    assert_eq!(outcome.document.tracks.len(), 1250);
    assert_eq!(outcome.document.sync.last_status, "success");
}

#[tokio::test]
async fn fetch_library_handles_empty_and_partial_page_counts() {
    let api = MockApi::new();
    api.push_library(Ok(page_json(0, Vec::new())));
    let (first_provider, _) = provider(api, vec![Ok("tok".to_string())]);
    let cancel = AtomicBool::new(false);
    let empty = fetch_library(&first_provider, &cancel, |_| {}).await;
    assert!(empty.complete);
    assert_eq!(empty.reported_total, Some(0));
    assert_eq!(empty.items.len(), 0);
    let outcome = apply_import(
        &VkLibraryDocument::empty(),
        &input(
            &empty.items,
            empty.complete,
            empty.cancelled,
            empty.error.as_deref(),
            empty.reported_total,
        ),
        1000,
    );
    assert_eq!(outcome.added, 0);
    assert!(!outcome.partial);
    assert_eq!(outcome.document.sync.last_status, "success");

    let api = MockApi::new();
    // Source reports 5 but returns only 2; offset still advances by page size.
    api.push_library(Ok(page_json(
        5,
        vec![
            audio_json(1, 1, "One", Some("https://psv4.vkuseraudio.ru/a/1.mp3")),
            audio_json(1, 2, "Two", Some("https://psv4.vkuseraudio.ru/a/2.mp3")),
        ],
    )));
    let (provider, _) = provider(api.clone(), vec![Ok("tok".to_string())]);
    let fetch = fetch_library(&provider, &cancel, |_| {}).await;
    assert!(fetch.complete);
    assert_eq!(fetch.items.len(), 2);
    assert_eq!(fetch.reported_total, Some(5));
    assert_eq!(fetch.returned_count, 2);
    assert_eq!(api.library_calls(), vec![(0, VK_LIBRARY_PAGE_SIZE)]);
    let outcome = apply_import(
        &VkLibraryDocument::empty(),
        &input(
            &fetch.items,
            fetch.complete,
            fetch.cancelled,
            fetch.error.as_deref(),
            fetch.reported_total,
        ),
        1000,
    );
    assert!(outcome.partial);
    assert_eq!(outcome.document.sync.last_status, "partial");
    assert_eq!(outcome.document.sync.reported_total, Some(5));
    assert_eq!(outcome.document.sync.returned_count, 2);
}

#[tokio::test]
async fn fetch_library_handles_partial_error_and_keeps_fetched_records() {
    let api = MockApi::new();
    api.push_library(Ok(page_json(
        300,
        vec![audio_json(
            1,
            1,
            "One",
            Some("https://psv4.vkuseraudio.ru/a/1.mp3"),
        )],
    )));
    api.push_library(Err(VkError::RateLimited));
    let (provider, _) = provider(api, vec![Ok("tok".to_string())]);
    let cancel = AtomicBool::new(false);
    let fetch = fetch_library(&provider, &cancel, |_| {}).await;
    assert!(!fetch.complete);
    assert_eq!(fetch.items.len(), 1);
    assert_eq!(
        fetch.error.as_deref(),
        Some("VK API rate limit or flood control")
    );
    let existing = VkLibraryDocument::empty();
    let outcome = apply_import(
        &existing,
        &input(
            &fetch.items,
            fetch.complete,
            fetch.cancelled,
            fetch.error.as_deref(),
            fetch.reported_total,
        ),
        1000,
    );
    assert_eq!(outcome.added, 1);
    assert!(outcome.partial);
    assert_eq!(outcome.document.tracks.len(), 1);
    assert_eq!(outcome.document.sync.last_successful_import_ms, None);
}

#[tokio::test]
async fn fetch_library_reports_expired_session_without_calling_api() {
    let api = MockApi::new();
    let (provider, session) = provider(
        api.clone(),
        vec![Ok("tok".to_string()), Err(VkError::SessionExpired)],
    );
    // First call gets tok, then returns AuthorizationFailed to trigger one refresh.
    api.push_library(Err(VkError::AuthorizationFailed));
    let cancel = AtomicBool::new(false);
    let fetch = fetch_library(&provider, &cancel, |_| {}).await;
    assert!(!fetch.complete);
    assert!(fetch.items.is_empty());
    assert_eq!(
        fetch.error.as_deref(),
        Some("VK session expired or was revoked")
    );
    assert_eq!(session.force_calls(), vec![false, true]);
    assert_eq!(api.library_calls(), vec![(0, VK_LIBRARY_PAGE_SIZE)]);
}

#[tokio::test]
async fn fetch_library_cancellation_keeps_safe_partial_result() {
    let api = MockApi::new();
    api.push_library(Ok(page_json(
        500,
        vec![
            audio_json(3, 1, "One", Some("https://psv4.vkuseraudio.ru/a/1.mp3")),
            audio_json(3, 2, "Two", Some("https://psv4.vkuseraudio.ru/a/2.mp3")),
        ],
    )));
    let (provider, _) = provider(api.clone(), vec![Ok("tok".to_string())]);
    let cancel = Arc::new(AtomicBool::new(false));
    let cancel_cb = Arc::clone(&cancel);
    let fetch = fetch_library(&provider, cancel.as_ref(), move |progress| {
        if progress.page == 1 {
            cancel_cb.store(true, Ordering::SeqCst);
        }
    })
    .await;
    assert!(fetch.cancelled);
    assert!(!fetch.complete);
    assert_eq!(fetch.items.len(), 2);
    assert_eq!(fetch.error, None);
    assert_eq!(api.library_calls().len(), 1);
    let outcome = apply_import(
        &VkLibraryDocument::empty(),
        &input(
            &fetch.items,
            fetch.complete,
            fetch.cancelled,
            fetch.error.as_deref(),
            fetch.reported_total,
        ),
        1000,
    );
    assert!(outcome.cancelled);
    assert!(outcome.partial);
    assert_eq!(outcome.document.sync.last_status, "cancelled");
    assert_eq!(outcome.document.tracks.len(), 2);
}

#[tokio::test]
async fn state_prevents_concurrent_import_and_cancels_active() {
    let state = VkLibraryState::new(fixture_dir("state"));
    let first = state.begin_import().expect("first import");
    assert!(state.begin_import().is_err());
    assert!(state.cancel_active());
    assert!(first.cancel.load(Ordering::SeqCst));
    state.finish_import(first.id);
    assert!(!state.cancel_active());
    let second = state.begin_import().expect("second import");
    state.finish_import(second.id);
}

#[test]
fn parsed_audio_page_does_not_expose_missing_metadata_or_urls() {
    let page = parse_audio_page(
        &page_json(
            2,
            vec![
                audio_json(
                    4,
                    5,
                    "With URL",
                    Some("https://psv4.vkuseraudio.ru/a/x.mp3?siren=1"),
                ),
                json!({"id": 6, "owner_id": 4, "title": "No Metadata"}),
            ],
        ),
        0,
    )
    .unwrap();
    assert_eq!(page.tracks.len(), 2);
    assert_eq!(page.skipped, 0);
    assert!(page.tracks[0].can_resolve_stream);
    assert!(!page.tracks[1].can_resolve_stream);
    assert_eq!(page.tracks[1].artist, None);
    assert!(page.tracks[1].album.is_none());
    let debug = format!("{:?}", page);
    assert!(!debug.contains("siren="));
    assert!(!debug.contains("vkuseraudio.ru"));
}

#[derive(Clone)]
struct CaptureSink {
    frames: Arc<Mutex<Vec<AudioFrame>>>,
}

impl EventSink for CaptureSink {
    fn emit_frame(&self, frame: &AudioFrame) {
        self.frames.lock().unwrap().push(frame.clone());
    }

    fn emit_status(&self, _status: &PlaybackStatus) {}
}

fn fixture_audio() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../fixtures/tone-10s.wav")
}

fn wait_until(timeout: Duration, mut check: impl FnMut() -> bool) -> bool {
    let deadline = Instant::now() + timeout;
    while Instant::now() < deadline {
        if check() {
            return true;
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    check()
}

#[tokio::test]
async fn imported_vk_track_plays_through_existing_player_core() {
    let stored = VkLibraryTrack::from_vk(
        &track_from_json(
            321,
            654,
            "Imported",
            Some("https://psv4.vkuseraudio.ru/a/b/file.mp3?siren=1"),
        ),
        1000,
        Some(0),
    );
    let api = MockApi::new();
    api.push_by_id(Ok(Some(audio_json(
        321,
        654,
        "Imported",
        Some("https://psv4.vkuseraudio.ru/a/b/file.mp3?siren=1"),
    ))));
    api.push_probe(Ok(StreamProbe {
        status: 206,
        content_type: Some("audio/mpeg".to_string()),
        content_length: Some(2048),
        content_range: Some("bytes 0-2047/7505501".to_string()),
        accept_ranges: Some("bytes".to_string()),
        first_bytes: b"ID3\x04\x00".to_vec(),
    }));
    let (provider, _session) = provider(api, vec![Ok("tok".to_string())]);
    let resolved = provider
        .resolve_stream(&stored.track_ref)
        .await
        .expect("resolve imported stream");
    assert_eq!(resolved.track_id, "321:654");
    let remote = remote_uri_source_from_resolved(&resolved);
    assert_eq!(remote.provider_id, "vk");
    assert_eq!(remote.track_id, "321:654");
    assert_eq!(remote.display_path, stored.id);

    let frames = Arc::new(Mutex::new(Vec::new()));
    let statuses = Arc::new(Mutex::new(Vec::new()));
    let factory_frames = Arc::clone(&frames);
    let fixture = fixture_audio();
    let factory: PipelineFactory = Box::new(move |_source, load_id, track_path| {
        GstPipeline::new_with_source_identified(
            &PlaybackSource::local(fixture.clone()),
            AudioSinkKind::FakeRealtime,
            Box::new(CaptureSink {
                frames: Arc::clone(&factory_frames),
            }),
            load_id,
            Some(track_path),
        )
    });
    let status_statuses = Arc::clone(&statuses);
    let service = PlaybackService::spawn(
        factory,
        Box::new(move |status| status_statuses.lock().unwrap().push(status.clone())),
    );
    let load_id = service.reserve_load_id();
    let loaded = service
        .load_remote_with_id(load_id, remote, None)
        .expect("load imported remote track");
    assert_eq!(loaded.track_path.as_deref(), Some("vk:321:654"));
    assert_eq!(loaded.source, AudioFrameSource::Live);
    assert!(
        wait_until(Duration::from_secs(5), || {
            frames
                .lock()
                .unwrap()
                .iter()
                .any(|frame| frame.load_id == load_id)
        }),
        "imported track did not reach PCM path"
    );
    assert!(
        frames
            .lock()
            .unwrap()
            .iter()
            .all(|frame| frame.load_id == load_id
                && frame.track_path.as_deref() == Some(stored.id.as_str()))
    );
    assert!(service.pause().is_ok());
    assert!(service.resume().is_ok());
    assert_eq!(service.seek(2_000).unwrap().position_ms, Some(2_000));
    assert!(service.stop().is_ok());
    assert!(
        statuses
            .lock()
            .unwrap()
            .iter()
            .all(|status| status.load_id == load_id
                && status.track_path.as_deref() == Some(stored.id.as_str()))
    );
    service.shutdown();
}

#[test]
fn import_fetch_failed_helper_is_safe() {
    let fetch = VkImportFetch::failed("VK session expired or was revoked".to_string());
    assert!(fetch.items.is_empty());
    assert!(!fetch.complete);
    assert_eq!(
        fetch.error.as_deref(),
        Some("VK session expired or was revoked")
    );
}
