//! VK Metadata & Playlists (Phase 2/3) mocked tests — no real VK mutations.

use std::collections::VecDeque;
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex};

use async_trait::async_trait;
use serde_json::{Value, json};

use kay_shell_lib::vk::{
    StreamProbe, VkApi, VkError, VkProvider, VkSessionProvider, parse_audio_item,
    parse_playlist_item, parse_playlist_page,
};
use kay_shell_lib::vk_library::VkLibraryState;
use kay_shell_lib::vk_library_store::{
    VK_LIBRARY_METADATA_VERSION, VkImportInput, VkImportTrack, VkLibraryDocument,
    apply_added_track, apply_import, apply_metadata_enrichment, load as load_vk_library,
    save as save_vk_library, tracks_needing_enrichment,
};
use kay_shell_lib::vk_playlist_store::{
    VkPlaylistStore, VkPlaylistsDocument, apply_created_playlist, apply_deleted_playlist,
    apply_playlist_meta, apply_playlist_tracks, load as load_playlists, merge_playlists,
    playlist_track_from_vk, save as save_playlists, set_playlist_tracks,
};
use kay_shell_lib::vk_playlists::{VkPlaylistState, fetch_all_playlists, fetch_playlist_tracks};

struct MockSession {
    tokens: Mutex<VecDeque<Result<String, VkError>>>,
    current: Mutex<Option<Result<String, VkError>>>,
    calls: Mutex<Vec<bool>>,
    user_id: i64,
}

impl MockSession {
    fn new(tokens: Vec<Result<String, VkError>>, user_id: i64) -> Arc<Self> {
        Arc::new(Self {
            tokens: Mutex::new(VecDeque::from(tokens)),
            current: Mutex::new(None),
            calls: Mutex::new(Vec::new()),
            user_id,
        })
    }
    fn calls(&self) -> Vec<bool> {
        self.calls.lock().unwrap().clone()
    }
}

#[async_trait]
impl VkSessionProvider for MockSession {
    async fn token(&self, force_refresh: bool) -> Result<String, VkError> {
        self.calls.lock().unwrap().push(force_refresh);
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
    async fn user_id(&self) -> Result<Option<i64>, VkError> {
        Ok(Some(self.user_id))
    }
}

#[derive(Default)]
struct MockApi {
    playlists: Mutex<VecDeque<Result<Value, VkError>>>,
    playlist_tracks: Mutex<VecDeque<Result<Value, VkError>>>,
    create_playlist: Mutex<VecDeque<Result<Value, VkError>>>,
    edit_playlist: Mutex<VecDeque<Result<Value, VkError>>>,
    delete_playlist: Mutex<VecDeque<Result<Value, VkError>>>,
    add_to_playlist: Mutex<VecDeque<Result<Value, VkError>>>,
    playlist_by_id: Mutex<VecDeque<Result<Value, VkError>>>,
    calls: Mutex<Vec<String>>,
}

impl MockApi {
    fn new() -> Arc<Self> {
        Arc::new(Self::default())
    }
    fn calls(&self) -> Vec<String> {
        self.calls.lock().unwrap().clone()
    }
}

#[async_trait]
impl VkApi for MockApi {
    async fn audio_search(&self, _: &str, _: &str, _: u32) -> Result<Value, VkError> {
        Err(VkError::UnexpectedResponse)
    }
    async fn audio_get_by_id(&self, _: &str, _: i64, _: i64) -> Result<Option<Value>, VkError> {
        Err(VkError::UnexpectedResponse)
    }
    async fn audio_get_page(&self, _: &str, _: u32, _: u32) -> Result<Value, VkError> {
        Err(VkError::UnexpectedResponse)
    }
    async fn probe_stream(&self, _: &str) -> Result<StreamProbe, VkError> {
        Err(VkError::UnexpectedResponse)
    }
    async fn audio_get_playlists(
        &self,
        _: &str,
        owner_id: i64,
        offset: u32,
        count: u32,
    ) -> Result<Value, VkError> {
        self.calls
            .lock()
            .unwrap()
            .push(format!("getPlaylists:{owner_id}:{offset}:{count}"));
        self.playlists
            .lock()
            .unwrap()
            .pop_front()
            .unwrap_or(Err(VkError::UnexpectedResponse))
    }
    async fn audio_get_playlist_by_id(
        &self,
        _: &str,
        owner_id: i64,
        playlist_id: i64,
    ) -> Result<Value, VkError> {
        self.calls
            .lock()
            .unwrap()
            .push(format!("getPlaylistById:{owner_id}:{playlist_id}"));
        self.playlist_by_id
            .lock()
            .unwrap()
            .pop_front()
            .unwrap_or(Err(VkError::UnexpectedResponse))
    }
    async fn audio_get_playlist_tracks(
        &self,
        _: &str,
        owner_id: i64,
        playlist_id: i64,
        offset: u32,
        count: u32,
    ) -> Result<Value, VkError> {
        self.calls.lock().unwrap().push(format!(
            "playlistTracks:{owner_id}:{playlist_id}:{offset}:{count}"
        ));
        self.playlist_tracks
            .lock()
            .unwrap()
            .pop_front()
            .unwrap_or(Err(VkError::UnexpectedResponse))
    }
    async fn audio_create_playlist(
        &self,
        _: &str,
        owner_id: i64,
        title: &str,
        description: Option<&str>,
    ) -> Result<Value, VkError> {
        self.calls.lock().unwrap().push(format!(
            "create:{owner_id}:{title}:{}",
            description.unwrap_or("")
        ));
        self.create_playlist
            .lock()
            .unwrap()
            .pop_front()
            .unwrap_or(Err(VkError::UnexpectedResponse))
    }
    async fn audio_edit_playlist(
        &self,
        _: &str,
        owner_id: i64,
        playlist_id: i64,
        title: &str,
        description: Option<&str>,
        audio_ids: Option<&str>,
    ) -> Result<Value, VkError> {
        self.calls.lock().unwrap().push(format!(
            "edit:{owner_id}:{playlist_id}:{title}:{}:{}",
            description.unwrap_or(""),
            audio_ids.unwrap_or("<none>")
        ));
        self.edit_playlist
            .lock()
            .unwrap()
            .pop_front()
            .unwrap_or(Err(VkError::UnexpectedResponse))
    }
    async fn audio_delete_playlist(
        &self,
        _: &str,
        owner_id: i64,
        playlist_id: i64,
    ) -> Result<Value, VkError> {
        self.calls
            .lock()
            .unwrap()
            .push(format!("delete:{owner_id}:{playlist_id}"));
        self.delete_playlist
            .lock()
            .unwrap()
            .pop_front()
            .unwrap_or(Err(VkError::UnexpectedResponse))
    }
    async fn audio_add_to_playlist(
        &self,
        _: &str,
        owner_id: i64,
        playlist_id: i64,
        audio_ids: &str,
    ) -> Result<Value, VkError> {
        self.calls
            .lock()
            .unwrap()
            .push(format!("addTo:{owner_id}:{playlist_id}:{audio_ids}"));
        self.add_to_playlist
            .lock()
            .unwrap()
            .pop_front()
            .unwrap_or(Err(VkError::UnexpectedResponse))
    }
}

fn provider(
    api: Arc<MockApi>,
    tokens: Vec<Result<String, VkError>>,
    user_id: i64,
) -> (VkProvider, Arc<MockSession>) {
    let session = MockSession::new(tokens, user_id);
    (VkProvider::new(api, session.clone()), session)
}

fn raw_track(owner_id: i64, id: i64, title: &str, url: Option<&str>) -> Value {
    let mut item = json!({
        "id": id, "owner_id": owner_id, "title": title,
        "artist": "Artist", "duration": 120,
        "main_artists": [{"id": "77", "name": "Artist", "domain": "artist_domain"}],
        "featured_artists": [{"id": "88", "name": "Feat", "domain": "feat_domain"}],
        "genre_id": 1001,
        "file_id": format!("file-{id}"),
        "release_audio_id": "release-1",
        "album": {"id": 10, "owner_id": -5, "title": "Album", "thumb": {"photo_600": "https://sun9.vkuserphoto.ru/a.jpg?sign=1"}},
        "thumb": {"photo_1200": "https://sun9.vkuserphoto.ru/hi.jpg?sign=1", "photo_600": "https://sun9.vkuserphoto.ru/600.jpg?sign=1"}
    });
    if let Some(url) = url {
        item["url"] = Value::String(url.to_string());
    }
    item
}

fn raw_playlist(owner_id: i64, id: i64, title: &str, count: u64, edit: bool) -> Value {
    json!({
        "id": id, "owner_id": owner_id, "type": "ugc", "title": title,
        "description": "desc", "count": count, "followers": 1, "plays": 2,
        "create_time": 100, "update_time": 200, "is_following": edit,
        "permissions": {"edit": edit, "delete": edit, "play": true, "share": true},
        "photo": {"photo_600": "https://sun9.vkuserphoto.ru/pl.jpg?sign=1"},
        "genres": [{"id": 1, "name": "Rock"}],
        "year": 2024,
        "main_artists": [{"id": "1", "name": "Artist", "domain": "artist"}]
    })
}

fn temp_dir(name: &str) -> std::path::PathBuf {
    let dir = std::env::temp_dir().join(format!("kay-vk-pl-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

#[test]
fn parses_extended_audio_metadata_and_genres() {
    let track = parse_audio_item(&raw_track(
        42,
        7,
        "Song",
        Some("https://psv4.vkuseraudio.ru/a/file.mp3?siren=1"),
    ))
    .unwrap();
    assert_eq!(track.artists.len(), 2);
    assert_eq!(track.artists[0].domain.as_deref(), Some("artist_domain"));
    assert_eq!(track.artists[1].name, "Feat");
    assert_eq!(track.genre_id, Some(1001));
    assert_eq!(track.genre.as_deref(), Some("Jazz & Blues"));
    assert_eq!(track.release_audio_id.as_deref(), Some("release-1"));
    assert_eq!(track.file_id.as_deref(), Some("file-7"));
    assert_eq!(
        track.artwork_url.as_deref(),
        Some("https://sun9.vkuserphoto.ru/hi.jpg?sign=1")
    );
    let minimal = parse_audio_item(&json!({"id": 1, "owner_id": 2, "title": "Min"})).unwrap();
    assert_eq!(minimal.genre, None);
    assert!(minimal.artists.is_empty());
    assert!(minimal.release_audio_id.is_none());
}

#[test]
fn parses_playlist_metadata_and_page() {
    let item = parse_playlist_item(&raw_playlist(42, 204, "List", 10, true)).unwrap();
    assert_eq!(item.playlist_id, 204);
    assert_eq!(
        item.cover_url.as_deref(),
        Some("https://sun9.vkuserphoto.ru/pl.jpg?sign=1")
    );
    assert_eq!(item.year, Some(2024));
    assert_eq!(item.genres, vec!["Rock".to_string()]);
    assert!(item.can_edit);
    assert!(item.can_delete);
    assert_eq!(item.artists[0].name, "Artist");
    let page = parse_playlist_page(
        &json!({"count": 2, "items": [raw_playlist(42, 1, "A", 1, true), {"bad": true}]}),
        0,
    )
    .unwrap();
    assert_eq!(page.total, Some(2));
    assert_eq!(page.playlists.len(), 1);
    assert_eq!(page.skipped, 1);
}

#[test]
fn enrichment_updates_existing_metadata_and_preserves_import_fields() {
    let dir = temp_dir("enrich");
    let original = parse_audio_item(&raw_track(
        42,
        7,
        "Old",
        Some("https://psv4.vkuseraudio.ru/a/x.mp3"),
    ))
    .unwrap();
    let items = vec![VkImportTrack {
        position: 3,
        track: original.clone(),
    }];
    let base = apply_import(
        &VkLibraryDocument::empty(),
        &VkImportInput {
            items: &items,
            complete: true,
            cancelled: false,
            error: None,
            reported_total: Some(1),
            returned_count: 1,
            pages: 1,
            invalid_skipped: 0,
        },
        1000,
    )
    .document;
    // Simulate old record from before Phase 2.
    let mut old_doc = base.clone();
    old_doc.tracks[0].metadata_version = 0;
    old_doc.tracks[0].genre = None;
    old_doc.tracks[0].genre_id = None;
    old_doc.tracks[0].title = "Old".to_string();
    save_vk_library(&dir, &old_doc).unwrap();
    let loaded = load_vk_library(&dir).unwrap();
    let needed = tracks_needing_enrichment(&loaded);
    assert_eq!(needed.len(), 1);

    let fresh = parse_audio_item(&raw_track(
        42,
        7,
        "New Title",
        Some("https://psv4.vkuseraudio.ru/a/x.mp3"),
    ))
    .unwrap();
    let outcome = apply_metadata_enrichment(&loaded, &[fresh], &needed, 2000);
    assert_eq!(outcome.updated, 1);
    assert_eq!(outcome.missing, 0);
    assert_eq!(outcome.remaining, 0);
    let track = &outcome.document.tracks[0];
    assert_eq!(track.title, "New Title");
    assert_eq!(track.genre.as_deref(), Some("Jazz & Blues"));
    assert_eq!(track.artists.len(), 2);
    assert_eq!(track.metadata_version, VK_LIBRARY_METADATA_VERSION);
    assert_eq!(track.added_at_ms, 1000);
    assert_eq!(track.position, Some(3));
    assert!(track.in_my_music);
    assert_eq!(track.source_refs, old_doc.tracks[0].source_refs);
    assert!(old_doc.tracks[0].title == "Old");
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn provider_fetches_playlist_pages_and_tracks_pagination() {
    let api = MockApi::new();
    api.playlists.lock().unwrap().push_back(Ok(json!({
        "count": 2,
        "items": [raw_playlist(42, 1, "One", 3, true), raw_playlist(42, 2, "Two", 2, false)]
    })));
    let (prov, _) = provider(api.clone(), vec![Ok("tok".to_string())], 42);
    let fetch = fetch_all_playlists(&prov, 42, &AtomicBool::new(false)).await;
    assert!(fetch.complete);
    assert_eq!(fetch.items.len(), 2);
    assert_eq!(fetch.reported_total, Some(2));
    assert_eq!(api.calls(), vec!["getPlaylists:42:0:100"]);

    let api = MockApi::new();
    api.playlist_tracks.lock().unwrap().push_back(Ok(json!({
        "count": 150,
        "items": [raw_track(100, 1, "First", Some("https://psv4.vkuseraudio.ru/a/1.mp3")), raw_track(100, 2, "Second", Some("https://psv4.vkuseraudio.ru/a/2.mp3"))]
    })));
    api.playlist_tracks.lock().unwrap().push_back(Ok(json!({
        "count": 150,
        "items": [raw_track(100, 3, "Third", None)]
    })));
    let (prov, _) = provider(api.clone(), vec![Ok("tok".to_string())], 42);
    let fetch = fetch_playlist_tracks(&prov, 42, 7, &AtomicBool::new(false)).await;
    // offset advanced by 100: second request offset 100 >= total 150 -> complete
    assert!(fetch.complete);
    assert_eq!(fetch.items.len(), 3);
    assert_eq!(fetch.items[0].position, 0);
    assert_eq!(fetch.items[1].position, 1);
    assert_eq!(fetch.items[2].position, 100);
    assert!(fetch.items[2].track.can_resolve_stream == false);
    assert_eq!(
        api.calls(),
        vec!["playlistTracks:42:7:0:100", "playlistTracks:42:7:100:100"]
    );
}

#[tokio::test]
async fn provider_creates_edits_deletes_and_adds_playlist_with_auth_refresh() {
    let api = MockApi::new();
    api.create_playlist
        .lock()
        .unwrap()
        .push_back(Err(VkError::AuthorizationFailed));
    api.create_playlist
        .lock()
        .unwrap()
        .push_back(Ok(raw_playlist(42, 500, "New", 0, true)));
    let (prov, session) = provider(
        api.clone(),
        vec![Ok("tok".to_string()), Ok("tok2".to_string())],
        42,
    );
    let created = prov.create_playlist("New", Some("desc")).await.unwrap();
    assert_eq!(created.playlist_id, 500);
    assert_eq!(session.calls(), vec![false, true]);
    assert_eq!(api.calls()[0], "create:42:New:desc");

    let api = MockApi::new();
    api.edit_playlist.lock().unwrap().push_back(Ok(json!(1)));
    api.delete_playlist.lock().unwrap().push_back(Ok(json!(1)));
    api.add_to_playlist
        .lock()
        .unwrap()
        .push_back(Ok(json!([{"audio_id": 1}])));
    let (prov, _) = provider(api.clone(), vec![Ok("tok".to_string())], 42);
    prov.edit_playlist(42, 5, "T", Some("D"), Some("1_2"))
        .await
        .unwrap();
    prov.delete_playlist(42, 5).await.unwrap();
    prov.add_to_playlist(
        42,
        5,
        &[kay_shell_lib::vk::VkTrackRef::parse("1:2").unwrap()],
    )
    .await
    .unwrap();
    assert_eq!(
        api.calls(),
        vec!["edit:42:5:T:D:1_2", "delete:42:5", "addTo:42:5:1_2"]
    );
}

#[tokio::test]
async fn provider_playlist_errors_are_safe() {
    let api = MockApi::new();
    let (prov, _) = provider(api.clone(), vec![Ok("tok".to_string())], 42);
    api.edit_playlist.lock().unwrap().push_back(Ok(json!(0)));
    assert_eq!(
        prov.edit_playlist(42, 1, "T", None, None).await,
        Err(VkError::ActionFailed)
    );
    api.delete_playlist
        .lock()
        .unwrap()
        .push_back(Err(VkError::RateLimited));
    assert_eq!(prov.delete_playlist(42, 1).await, Err(VkError::RateLimited));
    api.add_to_playlist
        .lock()
        .unwrap()
        .push_back(Err(VkError::Transport));
    assert_eq!(
        prov.add_to_playlist(
            42,
            1,
            &[kay_shell_lib::vk::VkTrackRef::parse("1:2").unwrap()]
        )
        .await,
        Err(VkError::Transport)
    );
    assert_eq!(
        prov.add_to_playlist(42, 1, &[]).await,
        Err(VkError::InvalidTrackRef)
    );
}

#[test]
fn playlist_store_merge_is_idempotent_and_preserves_local_data() {
    let dir = temp_dir("store");
    let local_library = b"{\"schema_version\":1,\"folders\":[],\"tracks\":[]}";
    let local_playlists = b"{\"schemaVersion\":1,\"playlists\":[{\"name\":\"Local\"}]}";
    std::fs::write(dir.join("library.json"), local_library).unwrap();
    std::fs::write(dir.join("playlists.json"), local_playlists).unwrap();
    let infos = vec![
        parse_playlist_item(&raw_playlist(42, 1, "One", 2, true)).unwrap(),
        parse_playlist_item(&raw_playlist(42, 2, "Two", 1, false)).unwrap(),
    ];
    let first = merge_playlists(
        &VkPlaylistsDocument::empty(),
        &infos,
        Some(42),
        true,
        false,
        None,
        Some(2),
        2,
        1000,
    );
    assert_eq!(first.added, 2);
    save_playlists(&dir, &first.document).unwrap();
    let second = merge_playlists(
        &first.document,
        &infos,
        Some(42),
        true,
        false,
        None,
        Some(2),
        2,
        2000,
    );
    assert_eq!(second.added, 0);
    assert_eq!(second.updated, 2);
    assert_eq!(second.document.playlists.len(), 2);
    assert_eq!(
        std::fs::read(dir.join("library.json")).unwrap(),
        local_library
    );
    assert_eq!(
        std::fs::read(dir.join("playlists.json")).unwrap(),
        local_playlists
    );
    let loaded = load_playlists(&dir).unwrap();
    assert_eq!(loaded.playlists.len(), 2);
    let stored = VkPlaylistStore::new(dir.clone());
    assert!(
        stored
            .with_locked_dir(|dir| Ok(load_playlists(dir).unwrap().playlists.len() == 2))
            .unwrap()
    );
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn playlist_tracks_preserve_order_pagination_and_handle_partial_errors() {
    let dir = temp_dir("tracks");
    let infos = vec![parse_playlist_item(&raw_playlist(42, 5, "List", 2, true)).unwrap()];
    let merged = merge_playlists(
        &VkPlaylistsDocument::empty(),
        &infos,
        Some(42),
        true,
        false,
        None,
        Some(1),
        1,
        1000,
    );
    let t1 = parse_audio_item(&raw_track(
        100,
        1,
        "A",
        Some("https://psv4.vkuseraudio.ru/a/1.mp3"),
    ))
    .unwrap();
    let t2 = parse_audio_item(&raw_track(
        100,
        2,
        "B",
        Some("https://psv4.vkuseraudio.ru/a/2.mp3"),
    ))
    .unwrap();
    let items = vec![
        VkImportTrack {
            position: 0,
            track: t1.clone(),
        },
        VkImportTrack {
            position: 1,
            track: t2.clone(),
        },
    ];
    let full = apply_playlist_tracks(&merged.document, 42, 5, &items, true, None, 0, 2000).unwrap();
    let playlist = &full.document.playlists[0];
    assert_eq!(playlist.tracks.len(), 2);
    assert_eq!(playlist.tracks[0].track_ref.audio_id, 1);
    assert_eq!(playlist.tracks[1].track_ref.audio_id, 2);
    assert_eq!(playlist.tracks[0].track_ref.owner_id, 100);
    assert!(playlist.tracks_complete);

    let partial = apply_playlist_tracks(
        &full.document,
        42,
        5,
        &[],
        false,
        Some("VK API rate limit or flood control"),
        0,
        3000,
    )
    .unwrap();
    assert!(partial.partial);
    assert_eq!(partial.document.playlists[0].tracks.len(), 2);
    assert_eq!(
        partial.document.playlists[0].tracks[0].entry_id,
        playlist.tracks[0].entry_id
    );

    let empty = apply_playlist_tracks(&full.document, 42, 5, &[], true, None, 0, 4000).unwrap();
    assert_eq!(empty.document.playlists[0].tracks.len(), 0);
    save_playlists(&dir, &full.document).unwrap();
    let loaded = load_playlists(&dir).unwrap();
    assert_eq!(
        loaded.playlists[0]
            .tracks
            .iter()
            .map(|track| track.title.clone())
            .collect::<Vec<_>>(),
        vec!["A", "B"]
    );
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn playlist_management_store_operations_never_touch_local_playlists() {
    let dir = temp_dir("manage");
    let local = b"{\"schemaVersion\":1,\"playlists\":[{\"id\":\"l1\"}]}";
    std::fs::write(dir.join("playlists.json"), local).unwrap();
    let info = parse_playlist_item(&raw_playlist(42, 5, "List", 1, true)).unwrap();
    let mut base = VkPlaylistsDocument::empty();
    base.sync.last_status = "partial".to_string();
    base.sync.reported_total = Some(193);
    base.sync.returned_count = 181;
    base.sync.partial = true;
    let doc = apply_created_playlist(&base, &info, Some(42), 1000);
    assert_eq!(doc.sync.reported_total, Some(193));
    assert_eq!(doc.sync.returned_count, 181);
    assert_eq!(doc.sync.last_status, "partial");
    let info2 = parse_playlist_item(&raw_playlist(42, 5, "Renamed", 1, true)).unwrap();
    let created = apply_created_playlist(&doc, &info2, Some(42), 1500);
    let edited = apply_playlist_meta(&created, 42, 5, "Final", Some("new desc"), 2000).unwrap();
    assert_eq!(edited.playlists[0].title, "Final");
    assert_eq!(edited.playlists[0].description.as_deref(), Some("new desc"));
    let t1 = parse_audio_item(&raw_track(100, 1, "A", None)).unwrap();
    let t2 = parse_audio_item(&raw_track(100, 2, "B", None)).unwrap();
    let v1 = playlist_track_from_vk(&t1, 0, &edited.playlists[0].id);
    let v2 = playlist_track_from_vk(&t2, 1, &edited.playlists[0].id);
    let with_tracks = set_playlist_tracks(&edited, 42, 5, vec![v1, v2], 3000).unwrap();
    assert_eq!(with_tracks.playlists[0].tracks.len(), 2);
    let reordered = set_playlist_tracks(
        &with_tracks,
        42,
        5,
        vec![
            with_tracks.playlists[0].tracks[1].clone(),
            with_tracks.playlists[0].tracks[0].clone(),
        ],
        4000,
    )
    .unwrap();
    assert_eq!(reordered.playlists[0].tracks[0].track_ref.audio_id, 2);
    assert_eq!(reordered.playlists[0].tracks[0].position, 0);
    assert_eq!(reordered.playlists[0].tracks[1].position, 1);
    let deleted = apply_deleted_playlist(&reordered, 42, 5);
    assert!(deleted.playlists.is_empty());
    assert_eq!(std::fs::read(dir.join("playlists.json")).unwrap(), local);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn playlist_document_contains_no_stream_urls_or_secrets() {
    let info = parse_playlist_item(&raw_playlist(42, 5, "List", 1, true)).unwrap();
    let mut doc = apply_created_playlist(&VkPlaylistsDocument::empty(), &info, Some(42), 1000);
    let t = parse_audio_item(&raw_track(
        100,
        1,
        "A",
        Some("https://psv4.vkuseraudio.ru/a/1.mp3?siren=secret"),
    ))
    .unwrap();
    let track = playlist_track_from_vk(&t, 0, &doc.playlists[0].id);
    doc = set_playlist_tracks(&doc, 42, 5, vec![track], 2000).unwrap();
    let raw = serde_json::to_string(&doc).unwrap();
    assert!(!raw.contains("vkuseraudio"));
    assert!(!raw.contains("siren="));
    assert!(!raw.contains("access_token"));
    assert!(!raw.contains("remixsid"));
    assert!(raw.contains("sun9.vkuserphoto.ru"));
}

#[test]
fn state_guards_prevent_concurrent_playlist_operations() {
    let state = VkPlaylistState::new(temp_dir("state"));
    state.begin_op("sync").expect("first");
    assert!(state.begin_op("create").is_err());
    state.finish_op();
    state.begin_op("create").expect("after finish");
    state.finish_op();
    let lib = VkLibraryState::new(temp_dir("libstate"));
    lib.begin_action("__x__").unwrap();
    assert!(lib.begin_action("__x__").is_err());
    lib.finish_action("__x__");
}

#[test]
fn metadata_enrichment_does_not_touch_local_library() {
    let dir = temp_dir("enrich-isolate");
    let local = b"{\"schema_version\":1,\"folders\":[],\"tracks\":[{\"id\":\"local\"}]}";
    std::fs::write(dir.join("library.json"), local).unwrap();
    let t = parse_audio_item(&raw_track(
        42,
        7,
        "X",
        Some("https://psv4.vkuseraudio.ru/a/x.mp3"),
    ))
    .unwrap();
    let items = vec![VkImportTrack {
        position: 0,
        track: t.clone(),
    }];
    let doc = apply_import(
        &VkLibraryDocument::empty(),
        &VkImportInput {
            items: &items,
            complete: true,
            cancelled: false,
            error: None,
            reported_total: Some(1),
            returned_count: 1,
            pages: 1,
            invalid_skipped: 0,
        },
        1000,
    )
    .document;
    let mut old = doc.clone();
    old.tracks[0].metadata_version = 0;
    let outcome = apply_metadata_enrichment(&old, &[t], &[old.tracks[0].track_ref], 2000);
    save_vk_library(&dir, &outcome.document).unwrap();
    assert_eq!(std::fs::read(dir.join("library.json")).unwrap(), local);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn library_add_still_preserves_extended_fields() {
    let source_ref = kay_shell_lib::vk::VkTrackRef::parse("100:200").unwrap();
    let copy = parse_audio_item(&raw_track(
        42,
        300,
        "Copy",
        Some("https://psv4.vkuseraudio.ru/a/c.mp3"),
    ))
    .unwrap();
    let added = apply_added_track(&VkLibraryDocument::empty(), source_ref, &copy, 1000);
    assert_eq!(
        added.document.tracks[0].genre.as_deref(),
        Some("Jazz & Blues")
    );
    assert_eq!(
        added.document.tracks[0].release_audio_id.as_deref(),
        Some("release-1")
    );
}
