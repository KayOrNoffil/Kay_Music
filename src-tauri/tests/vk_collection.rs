//! VK Music Actions (Phase 1: My Music Management) — mocked tests.
//!
//! Covers state determination, add/delete responses, auth refresh, network
//! errors, partial VK errors, idempotency guards, persistence and local data
//! isolation. No real VK network or account mutation happens here.

use std::collections::VecDeque;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use async_trait::async_trait;
use serde_json::{Value, json};

use kay_shell_lib::vk::{
    StreamProbe, VkApi, VkError, VkProvider, VkSessionProvider, VkTrack, VkTrackRef,
    parse_audio_item,
};
use kay_shell_lib::vk_library::VkLibraryState;
use kay_shell_lib::vk_library_store::{
    VkImportInput, VkImportTrack, VkLibraryDocument, VkLibraryTrack, apply_added_track,
    apply_import, apply_removed_track, collection_state, find_collection_match, load,
    resolve_add_source_ref, resolve_delete_target_ref, save,
};

type TokenResult = Result<String, VkError>;
type TokenList = Vec<TokenResult>;

struct MockSession {
    tokens: Mutex<VecDeque<TokenResult>>,
    current: Mutex<Option<TokenResult>>,
    force_calls: Mutex<Vec<bool>>,
}

impl MockSession {
    fn new(tokens: TokenList) -> Arc<Self> {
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

#[derive(Default)]
struct MockApi {
    get_ids: Mutex<VecDeque<Result<Value, VkError>>>,
    add: Mutex<VecDeque<Result<Value, VkError>>>,
    delete: Mutex<VecDeque<Result<Value, VkError>>>,
    calls: Mutex<Vec<String>>,
}

impl MockApi {
    fn new() -> Arc<Self> {
        Arc::new(Self::default())
    }

    fn push_get_ids(&self, result: Result<Value, VkError>) {
        self.get_ids.lock().unwrap().push_back(result);
    }
    fn push_add(&self, result: Result<Value, VkError>) {
        self.add.lock().unwrap().push_back(result);
    }
    fn push_delete(&self, result: Result<Value, VkError>) {
        self.delete.lock().unwrap().push_back(result);
    }
    fn calls(&self) -> Vec<String> {
        self.calls.lock().unwrap().clone()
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
        Err(VkError::UnexpectedResponse)
    }

    async fn audio_get_page(
        &self,
        _access_token: &str,
        _offset: u32,
        _count: u32,
    ) -> Result<Value, VkError> {
        Err(VkError::UnexpectedResponse)
    }

    async fn audio_get_ids(&self, _access_token: &str, audio_ids: &str) -> Result<Value, VkError> {
        self.calls
            .lock()
            .unwrap()
            .push(format!("get_ids:{audio_ids}"));
        self.get_ids
            .lock()
            .unwrap()
            .pop_front()
            .unwrap_or(Err(VkError::UnexpectedResponse))
    }

    async fn audio_add(
        &self,
        _access_token: &str,
        owner_id: i64,
        audio_id: i64,
    ) -> Result<Value, VkError> {
        self.calls
            .lock()
            .unwrap()
            .push(format!("add:{owner_id}:{audio_id}"));
        self.add
            .lock()
            .unwrap()
            .pop_front()
            .unwrap_or(Err(VkError::UnexpectedResponse))
    }

    async fn audio_delete(
        &self,
        _access_token: &str,
        owner_id: i64,
        audio_id: i64,
    ) -> Result<Value, VkError> {
        self.calls
            .lock()
            .unwrap()
            .push(format!("delete:{owner_id}:{audio_id}"));
        self.delete
            .lock()
            .unwrap()
            .pop_front()
            .unwrap_or(Err(VkError::UnexpectedResponse))
    }

    async fn probe_stream(&self, _url: &str) -> Result<StreamProbe, VkError> {
        Err(VkError::UnexpectedResponse)
    }
}

fn provider(api: Arc<MockApi>, tokens: TokenList) -> (VkProvider, Arc<MockSession>) {
    let session = MockSession::new(tokens);
    (VkProvider::new(api, session.clone()), session)
}

fn raw_track(owner_id: i64, id: i64, title: &str, file_id: Option<&str>) -> Value {
    let mut item = json!({
        "id": id,
        "owner_id": owner_id,
        "title": title,
        "artist": "Artist",
        "duration": 188,
        "url": "https://psv4.vkuseraudio.ru/a/b/file.mp3?siren=1",
        "thumb": {"photo_300": "https://img.example/cover.jpg"},
        "album": {"id": 7, "owner_id": 5, "title": "Album"}
    });
    if let Some(file_id) = file_id {
        item["file_id"] = Value::String(file_id.to_string());
    }
    item
}

fn track(owner_id: i64, id: i64, title: &str, file_id: Option<&str>) -> VkTrack {
    parse_audio_item(&raw_track(owner_id, id, title, file_id)).expect("track fixture")
}

fn page(items: Vec<Value>) -> Value {
    json!({"count": items.len(), "items": items})
}

fn temp_dir(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("kay-vk-actions-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).expect("mkdir");
    dir
}

#[test]
fn collection_state_detects_exact_source_link_and_file_id() {
    let source_ref = VkTrackRef::parse("474499160:456632213").unwrap();
    let new_track = track(446806099, 456246171, "Radioactive", Some("file-uuid-1"));
    let base = VkLibraryDocument::empty();
    let added = apply_added_track(&base, source_ref, &new_track, 2000);
    let document = added.document;

    let exact = collection_state(
        &document,
        VkTrackRef::parse("446806099:456246171").unwrap(),
        None,
    );
    assert!(exact.in_my_music);
    assert_eq!(exact.matched_by.as_deref(), Some("id"));
    assert_eq!(
        exact.library_track_id.as_deref(),
        Some("vk:446806099:456246171")
    );

    let linked = collection_state(&document, source_ref, None);
    assert!(linked.in_my_music);
    assert_eq!(linked.matched_by.as_deref(), Some("source_link"));
    assert_eq!(
        linked.library_track_id.as_deref(),
        Some("vk:446806099:456246171")
    );

    let by_file = collection_state(
        &document,
        VkTrackRef::parse("111:222").unwrap(),
        Some("file-uuid-1"),
    );
    assert!(by_file.in_my_music);
    assert_eq!(by_file.matched_by.as_deref(), Some("file_id"));

    let unknown = collection_state(
        &document,
        VkTrackRef::parse("999:888").unwrap(),
        Some("other-file"),
    );
    assert!(!unknown.in_my_music);
    assert!(unknown.library_track_id.is_none());

    let mut inactive_doc = document.clone();
    inactive_doc.tracks[0].in_my_music = false;
    let inactive = collection_state(&inactive_doc, source_ref, None);
    assert!(!inactive.in_my_music);
    assert_eq!(
        inactive.library_track_id.as_deref(),
        Some("vk:446806099:456246171")
    );
}

#[test]
fn apply_added_track_adds_copy_and_is_idempotent() {
    let source_ref = VkTrackRef::parse("474499160:456632213").unwrap();
    let copy = track(446806099, 456246171, "Radioactive", Some("file-uuid-1"));
    let base = VkLibraryDocument::empty();
    let first = apply_added_track(&base, source_ref, &copy, 1000);
    assert!(!first.already_added);
    assert_eq!(first.track_id, "vk:446806099:456246171");
    assert_eq!(first.document.tracks.len(), 1);
    let stored = &first.document.tracks[0];
    assert_eq!(stored.track_ref, copy.track_ref);
    assert_eq!(stored.source_refs, vec![source_ref]);
    assert_eq!(stored.file_id.as_deref(), Some("file-uuid-1"));
    assert!(stored.in_my_music);
    assert!(stored.available);
    assert_eq!(stored.added_at_ms, 1000);

    let second = apply_added_track(&first.document, source_ref, &copy, 2000);
    assert!(second.already_added);
    assert_eq!(second.track_id, first.track_id);
    assert_eq!(second.document.tracks.len(), 1);
    assert_eq!(second.document, first.document);

    // Same title, different VK identity stays a separate record.
    let other = track(446806099, 456246172, "Radioactive", Some("file-uuid-2"));
    let third = apply_added_track(
        &second.document,
        VkTrackRef::parse("1:2").unwrap(),
        &other,
        3000,
    );
    assert!(!third.already_added);
    assert_eq!(third.document.tracks.len(), 2);
}

#[test]
fn apply_removed_track_preserves_kay_record_and_is_idempotent() {
    let dir = temp_dir("isolation");
    let local_library = b"{\"schema_version\":1,\"folders\":[],\"tracks\":[{\"local\":true}]}";
    let local_playlists = b"{\"schema_version\":1,\"playlists\":[{\"name\":\"My List\"}]}";
    std::fs::write(dir.join("library.json"), local_library).unwrap();
    std::fs::write(dir.join("playlists.json"), local_playlists).unwrap();

    let source_ref = VkTrackRef::parse("474499160:456632213").unwrap();
    let copy = track(446806099, 456246171, "Radioactive", Some("file-uuid-1"));
    let added = apply_added_track(&VkLibraryDocument::empty(), source_ref, &copy, 1000);
    save(&dir, &added.document).expect("save initial");
    let before = load(&dir).expect("load initial");

    let removed = apply_removed_track(&before, source_ref, None, 2000);
    assert!(removed.removed);
    assert!(!removed.already_absent);
    assert_eq!(removed.track_id.as_deref(), Some("vk:446806099:456246171"));
    assert_eq!(removed.document.tracks.len(), 1);
    let kept = &removed.document.tracks[0];
    assert_eq!(kept.title, "Radioactive");
    assert_eq!(kept.file_id.as_deref(), Some("file-uuid-1"));
    assert_eq!(kept.added_at_ms, 1000);
    assert_eq!(kept.source_refs, vec![source_ref]);
    assert!(!kept.in_my_music);
    assert!(!kept.available);
    assert!(!kept.can_resolve_stream);
    assert_eq!(kept.missing_since_ms, Some(2000));

    save(&dir, &removed.document).expect("save removed");
    assert_eq!(
        std::fs::read(dir.join("library.json")).unwrap(),
        local_library
    );
    assert_eq!(
        std::fs::read(dir.join("playlists.json")).unwrap(),
        local_playlists
    );

    let again = apply_removed_track(&removed.document, source_ref, None, 3000);
    assert!(!again.removed);
    assert!(again.already_absent);
    assert_eq!(again.document, removed.document);
    assert_eq!(
        collection_state(&again.document, source_ref, None).in_my_music,
        false
    );
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn reimport_reactivates_track_and_missing_marks_membership_without_deleting() {
    let source_ref = VkTrackRef::parse("10:20").unwrap();
    let copy = track(446806099, 456246171, "Song", Some("file-1"));
    let added = apply_added_track(&VkLibraryDocument::empty(), source_ref, &copy, 1000);

    let empty_items: Vec<VkImportTrack> = Vec::new();
    let missing = apply_import(
        &added.document,
        &VkImportInput {
            items: &empty_items,
            complete: true,
            cancelled: false,
            error: None,
            reported_total: Some(0),
            returned_count: 0,
            pages: 1,
            invalid_skipped: 0,
        },
        2000,
    );
    assert_eq!(missing.document.tracks.len(), 1);
    assert!(!missing.document.tracks[0].in_my_music);
    assert!(!missing.document.tracks[0].available);
    assert_eq!(missing.document.tracks[0].source_refs, vec![source_ref]);

    let returned_items = vec![VkImportTrack {
        position: 0,
        track: copy.clone(),
    }];
    let reactivated = apply_import(
        &missing.document,
        &VkImportInput {
            items: &returned_items,
            complete: true,
            cancelled: false,
            error: None,
            reported_total: Some(1),
            returned_count: 1,
            pages: 1,
            invalid_skipped: 0,
        },
        3000,
    );
    assert_eq!(reactivated.document.tracks.len(), 1);
    assert!(reactivated.document.tracks[0].in_my_music);
    assert!(reactivated.document.tracks[0].available);
    assert_eq!(reactivated.document.tracks[0].source_refs, vec![source_ref]);
}

#[test]
fn partial_import_does_not_clear_membership() {
    let source_ref = VkTrackRef::parse("10:20").unwrap();
    let copy = track(446806099, 456246171, "Song", Some("file-1"));
    let added = apply_added_track(&VkLibraryDocument::empty(), source_ref, &copy, 1000);
    let items: Vec<VkImportTrack> = Vec::new();
    let partial = apply_import(
        &added.document,
        &VkImportInput {
            items: &items,
            complete: false,
            cancelled: false,
            error: Some("VK API rate limit or flood control"),
            reported_total: Some(10),
            returned_count: 0,
            pages: 1,
            invalid_skipped: 0,
        },
        2000,
    );
    assert!(partial.document.tracks[0].in_my_music);
    assert!(partial.document.tracks[0].available);
}

#[test]
fn resolves_source_and_delete_targets() {
    let source_ref = VkTrackRef::parse("100:200").unwrap();
    let copy = track(446806099, 300, "Song", Some("file-1"));
    let added = apply_added_track(&VkLibraryDocument::empty(), source_ref, &copy, 1000);
    assert_eq!(
        resolve_add_source_ref(&added.document, source_ref),
        source_ref
    );
    let copy_ref = VkTrackRef::parse("446806099:300").unwrap();
    assert_eq!(
        resolve_add_source_ref(&added.document, copy_ref),
        source_ref
    );
    assert_eq!(
        resolve_delete_target_ref(&added.document, source_ref, None),
        Some(copy_ref)
    );
    assert_eq!(
        resolve_delete_target_ref(&added.document, copy_ref, None),
        Some(copy_ref)
    );
    assert_eq!(
        resolve_delete_target_ref(&added.document, VkTrackRef::parse("9:9").unwrap(), None),
        None
    );
    assert!(find_collection_match(&added.document, source_ref, None).is_some());
}

#[test]
fn persisted_action_document_has_no_stream_url_or_secrets() {
    let dir = temp_dir("secrets");
    let copy = track(446806099, 456246171, "Song", Some("file-1"));
    let added = apply_added_track(
        &VkLibraryDocument::empty(),
        VkTrackRef::parse("100:200").unwrap(),
        &copy,
        1000,
    );
    save(&dir, &added.document).expect("save");
    let raw = std::fs::read_to_string(dir.join("vk_library.json")).unwrap();
    assert!(!raw.contains("vkuseraudio"));
    assert!(!raw.contains("siren="));
    assert!(!raw.contains("access_token"));
    assert!(!raw.contains("remixsid"));
    assert!(!raw.contains("\"url\""));
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn state_guards_prevent_concurrent_action_and_import() {
    let state = VkLibraryState::new(temp_dir("state"));
    state.begin_action("vk:1:2").expect("first action");
    assert!(state.begin_action("vk:1:2").is_err());
    state.begin_action("vk:3:4").expect("different track");
    assert!(state.begin_import().is_err());
    state.finish_action("vk:1:2");
    state.finish_action("vk:3:4");
    let import = state.begin_import().expect("import allowed");
    assert!(state.begin_action("vk:1:2").is_err());
    state.finish_import(import.id);
    state.begin_action("vk:1:2").expect("action after import");
    state.finish_action("vk:1:2");
}

#[tokio::test]
async fn provider_add_success_uses_new_copy_ref_and_metadata() {
    let api = MockApi::new();
    let source_ref = VkTrackRef::parse("474499160:456632213").unwrap();
    api.push_add(Ok(json!({
        "items_count": 1,
        "errors_count": 0,
        "items": [{"new_audio_id": 456246171, "audio_raw_id": "474499160_456632213", "new_owner_id": 446806099}],
        "errors": []
    })));
    api.push_get_ids(Ok(page(vec![raw_track(
        446806099,
        456246171,
        "Radioactive",
        Some("file-uuid-1"),
    )])));
    let (provider, session) = provider(api.clone(), vec![Ok("tok".to_string())]);
    let added = provider.add_to_library(&source_ref).await.unwrap();
    assert_eq!(added.source_ref, source_ref);
    assert_eq!(
        added.new_ref,
        VkTrackRef::parse("446806099:456246171").unwrap()
    );
    assert_eq!(added.track.id, "446806099:456246171");
    assert_eq!(added.track.file_id.as_deref(), Some("file-uuid-1"));
    assert_eq!(
        api.calls(),
        vec!["add:474499160:456632213", "get_ids:456246171"]
    );
    assert_eq!(session.force_calls(), vec![false, false]);
}

#[tokio::test]
async fn provider_add_handles_numeric_response_and_auth_refresh() {
    let api = MockApi::new();
    let source_ref = VkTrackRef::parse("1:2").unwrap();
    api.push_add(Err(VkError::AuthorizationFailed));
    api.push_add(Ok(json!(999)));
    api.push_get_ids(Ok(page(vec![raw_track(55, 999, "Numeric", None)])));
    let (provider, session) = provider(
        api.clone(),
        vec![Ok("tok".to_string()), Ok("tok2".to_string())],
    );
    let added = provider.add_to_library(&source_ref).await.unwrap();
    assert_eq!(added.new_ref, VkTrackRef::parse("55:999").unwrap());
    assert_eq!(added.track.title, "Numeric");
    assert_eq!(session.force_calls(), vec![false, true, false]);
    assert_eq!(api.calls()[0], "add:1:2");
    assert_eq!(api.calls()[1], "add:1:2");
    assert_eq!(api.calls()[2], "get_ids:999");
}

#[tokio::test]
async fn provider_add_surfaces_partial_error_and_network_error() {
    let api = MockApi::new();
    let source_ref = VkTrackRef::parse("1:2").unwrap();
    api.push_add(Ok(json!({
        "items_count": 0,
        "errors_count": 1,
        "items": [],
        "errors": [{"error_code": 201, "error_msg": "secret"}]
    })));
    let (prov, _) = provider(api, vec![Ok("tok".to_string())]);
    assert_eq!(
        prov.add_to_library(&source_ref).await.unwrap_err(),
        VkError::AccessDenied
    );

    let api = MockApi::new();
    api.push_add(Err(VkError::Transport));
    let (prov, _) = provider(api, vec![Ok("tok".to_string())]);
    assert_eq!(
        prov.add_to_library(&source_ref).await.unwrap_err(),
        VkError::Transport
    );
}

#[tokio::test]
async fn provider_delete_success_auth_refresh_and_errors() {
    let api = MockApi::new();
    let target_ref = VkTrackRef::parse("446806099:456246171").unwrap();
    api.push_delete(Err(VkError::AuthorizationFailed));
    api.push_delete(Ok(json!({"audio_ids": ["446806099_456246171"]})));
    let (prov, session) = provider(
        api.clone(),
        vec![Ok("tok".to_string()), Ok("tok2".to_string())],
    );
    let removed = prov.delete_from_library(&target_ref).await.unwrap();
    assert_eq!(removed.removed_audio_ids, vec!["446806099_456246171"]);
    assert_eq!(session.force_calls(), vec![false, true]);
    assert_eq!(
        api.calls(),
        vec!["delete:446806099:456246171", "delete:446806099:456246171"]
    );

    let api = MockApi::new();
    api.push_delete(Ok(json!({"audio_ids": []})));
    let (prov, _) = provider(api, vec![Ok("tok".to_string())]);
    assert!(
        prov.delete_from_library(&target_ref)
            .await
            .unwrap()
            .removed_audio_ids
            .is_empty()
    );

    let api = MockApi::new();
    api.push_delete(Ok(json!(false)));
    let (prov, _) = provider(api, vec![Ok("tok".to_string())]);
    assert_eq!(
        prov.delete_from_library(&target_ref).await,
        Err(VkError::ActionFailed)
    );

    let api = MockApi::new();
    api.push_delete(Err(VkError::RateLimited));
    let (prov, _) = provider(api, vec![Ok("tok".to_string())]);
    assert_eq!(
        prov.delete_from_library(&target_ref).await,
        Err(VkError::RateLimited)
    );

    let api = MockApi::new();
    api.push_delete(Err(VkError::Transport));
    let (prov, _) = provider(api, vec![Ok("tok".to_string())]);
    assert_eq!(
        prov.delete_from_library(&target_ref).await,
        Err(VkError::Transport)
    );
}

#[tokio::test]
async fn provider_exact_membership_check_uses_audio_get_ids() {
    let api = MockApi::new();
    let ref_inside = VkTrackRef::parse("55:77").unwrap();
    api.push_get_ids(Ok(page(vec![raw_track(55, 77, "Inside", None)])));
    let (provider, _) = provider(api.clone(), vec![Ok("tok".to_string())]);
    assert!(provider.library_contains_exact(&ref_inside).await.unwrap());
    assert_eq!(api.calls(), vec!["get_ids:77"]);

    api.push_get_ids(Ok(page(vec![raw_track(55, 88, "Different", None)])));
    assert!(!provider.library_contains_exact(&ref_inside).await.unwrap());

    api.push_get_ids(Err(VkError::Transport));
    assert_eq!(
        provider.library_contains_exact(&ref_inside).await,
        Err(VkError::Transport)
    );
}

#[tokio::test]
async fn provider_exact_membership_refreshes_token_once() {
    let api = MockApi::new();
    let ref_inside = VkTrackRef::parse("55:77").unwrap();
    api.push_get_ids(Err(VkError::AuthorizationFailed));
    api.push_get_ids(Ok(page(vec![raw_track(55, 77, "Inside", None)])));
    let (provider, session) = provider(api, vec![Ok("tok".to_string()), Ok("tok2".to_string())]);
    assert!(provider.library_contains_exact(&ref_inside).await.unwrap());
    assert_eq!(session.force_calls(), vec![false, true]);
}

#[test]
fn track_fingerprint_is_optional_and_not_identity() {
    let with_file = track(1, 2, "Same", Some("same-file"));
    let other = track(3, 4, "Same", Some("same-file"));
    let stored = VkLibraryTrack::from_vk(&with_file, 100, Some(0));
    assert_eq!(stored.id, "vk:1:2");
    assert_eq!(stored.file_id.as_deref(), Some("same-file"));
    assert!(stored.in_my_music);
    assert!(stored.source_refs.is_empty());
    assert_ne!(stored.id, format!("vk:{}", other.id));
}
