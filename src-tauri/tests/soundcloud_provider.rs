//! Mocked tests for the SC-01 SoundCloud provider skeleton.
//!
//! No real network calls, no SoundCloud account and no secrets are used. The
//! mock transport implements the same async boundary as the production
//! reqwest transport.

use std::collections::VecDeque;
use std::sync::{Arc, Mutex};

use async_trait::async_trait;
use serde_json::{Value, json};

use kay_shell_lib::soundcloud::api::{SearchRequest, SoundCloudApi};
use kay_shell_lib::soundcloud::api_official::{OfficialApi, search_official};
use kay_shell_lib::soundcloud::api_v2::WebApiV2;
use kay_shell_lib::soundcloud::client_id::{ClientIdSource, StaticClientId, UnavailableClientId};
use kay_shell_lib::soundcloud::error::SoundCloudError;
use kay_shell_lib::soundcloud::http::{
    HttpResponse, SoundCloudEndpoints, SoundCloudTransport,
};
use kay_shell_lib::soundcloud::models::{
    SoundCloudBackendKind, SoundCloudSearchItem, SoundCloudSearchKind, SoundCloudUnavailableReason,
    parse_playlist, parse_search_page, parse_track, parse_user,
};
use kay_shell_lib::soundcloud::provider::SoundCloudProvider;
use kay_shell_lib::soundcloud::session::{
    MemorySoundCloudStore, NoSession, SoundCloudSession, SoundCloudSessionManager,
    SoundCloudSessionProvider,
};

const TRACKS_FIXTURE: &str = include_str!("fixtures/soundcloud/search_tracks.json");
const USERS_FIXTURE: &str = include_str!("fixtures/soundcloud/search_users.json");
const PLAYLISTS_FIXTURE: &str = include_str!("fixtures/soundcloud/search_playlists.json");
const ALBUMS_FIXTURE: &str = include_str!("fixtures/soundcloud/search_albums.json");

#[derive(Debug, Clone)]
struct CapturedRequest {
    url: String,
    headers: Vec<(String, String)>,
}

struct MockTransport {
    responses: Mutex<VecDeque<Result<HttpResponse, SoundCloudError>>>,
    calls: Mutex<Vec<CapturedRequest>>,
}

impl MockTransport {
    fn new(responses: Vec<Result<HttpResponse, SoundCloudError>>) -> Arc<Self> {
        Arc::new(Self {
            responses: Mutex::new(VecDeque::from(responses)),
            calls: Mutex::new(Vec::new()),
        })
    }

    fn calls(&self) -> Vec<CapturedRequest> {
        self.calls.lock().unwrap().clone()
    }
}

#[async_trait]
impl SoundCloudTransport for MockTransport {
    async fn get(
        &self,
        url: &str,
        headers: &[(String, String)],
    ) -> Result<HttpResponse, SoundCloudError> {
        self.calls.lock().unwrap().push(CapturedRequest {
            url: url.to_string(),
            headers: headers.to_vec(),
        });
        self.responses
            .lock()
            .unwrap()
            .pop_front()
            .unwrap_or(Err(SoundCloudError::UnexpectedResponse))
    }
}

fn ok_json(body: &str) -> Result<HttpResponse, SoundCloudError> {
    Ok(HttpResponse {
        status: 200,
        retry_after_sec: None,
        body: body.to_string(),
    })
}

struct TestSession {
    token: Option<String>,
    configured: bool,
    connected: bool,
}

impl TestSession {
    fn connected(token: &str) -> Arc<Self> {
        Arc::new(Self {
            token: Some(token.to_string()),
            configured: true,
            connected: true,
        })
    }

}

#[async_trait]
impl SoundCloudSessionProvider for TestSession {
    async fn access_token(&self) -> Result<String, SoundCloudError> {
        self.token
            .clone()
            .ok_or(SoundCloudError::NotConfigured)
    }

    fn is_configured(&self) -> bool {
        self.configured
    }

    fn is_connected(&self) -> bool {
        self.connected
    }
}

fn test_client_id() -> Arc<dyn ClientIdSource> {
    Arc::new(StaticClientId::new("A".repeat(32)).expect("valid static test id"))
}

#[test]
fn parses_tracks_fixture_without_inventing_fields() {
    let value: Value = serde_json::from_str(TRACKS_FIXTURE).unwrap();
    let page = parse_search_page(
        SoundCloudSearchKind::Tracks,
        &value,
        "lofi",
        0,
        2,
        SoundCloudBackendKind::Unofficial,
    )
    .unwrap();
    assert_eq!(page.items.len(), 2);
    assert_eq!(page.skipped, 1);
    assert_eq!(page.total, Some(5));
    assert_eq!(page.next_offset, Some(2));
    assert!(page.has_more);
    assert_eq!(page.source, SoundCloudBackendKind::Unofficial);

    let SoundCloudSearchItem::Track(first) = &page.items[0] else {
        panic!("expected a track");
    };
    assert_eq!(first.id, "2444399448");
    assert_eq!(first.urn, "soundcloud:tracks:2444399448");
    assert_eq!(first.title, "Test Track");
    assert_eq!(first.artist.as_deref(), Some("Duy Manh"));
    assert_eq!(first.uploader_name.as_deref(), Some("uploader_one"));
    assert_eq!(first.album, None);
    assert_eq!(first.duration_ms, Some(268817));
    assert_eq!(first.playable_duration_ms, Some(268863));
    assert_eq!(first.tags, vec!["lofi".to_string(), "chill".to_string()]);
    assert_eq!(first.release_year, Some(2024));
    assert_eq!(first.explicit, Some(false));
    assert_eq!(first.stats.as_ref().and_then(|s| s.playback_count), Some(100));
    assert!(first.can_resolve_stream);
    assert!(!first.is_preview);
    assert_eq!(first.unavailable_reason, None);

    let SoundCloudSearchItem::Track(second) = &page.items[1] else {
        panic!("expected a track");
    };
    assert_eq!(second.id, "1590150383");
    assert_eq!(second.artist.as_deref(), Some("slayyyter"));
    assert_eq!(second.album, None);
    assert_eq!(second.artwork_url, None);
    assert_eq!(second.playable_duration_ms, Some(30000));
    assert_eq!(second.duration_ms, Some(143618));
    assert!(second.is_preview);
    assert_eq!(
        second.unavailable_reason,
        Some(SoundCloudUnavailableReason::PreviewOnly)
    );
    assert!(second.can_resolve_stream);
}

#[test]
fn parses_minimal_track_without_fake_metadata() {
    let track = parse_track(&json!({ "id": 5, "title": "Only Title" })).unwrap();
    assert_eq!(track.id, "5");
    assert_eq!(track.urn, "soundcloud:tracks:5");
    assert_eq!(track.artist, None);
    assert_eq!(track.album, None);
    assert_eq!(track.duration_ms, None);
    assert_eq!(track.playable_duration_ms, None);
    assert_eq!(track.artwork_url, None);
    assert_eq!(track.genre, None);
    assert_eq!(track.stats, None);
    assert_eq!(track.release_year, None);
    assert_eq!(track.explicit, None);
    assert!(!track.is_preview);
    assert!(track.can_resolve_stream);
    assert!(parse_track(&json!({ "id": 5, "title": "  " })).is_err());
}

#[test]
fn classifies_drm_and_blocked_tracks_safely() {
    let drm = parse_track(&json!({
        "id": 7,
        "title": "DRM Track",
        "streamable": true,
        "policy": "MONETIZE",
        "media": {
            "transcodings": [
                { "snipped": false, "format": { "protocol": "cbc-encrypted-hls" } },
                { "snipped": false, "format": { "protocol": "ctr-encrypted-hls" } }
            ]
        }
    }))
    .unwrap();
    assert!(!drm.can_resolve_stream);
    assert_eq!(drm.unavailable_reason, Some(SoundCloudUnavailableReason::DrmProtected));

    let blocked = parse_track(&json!({
        "id": 8,
        "title": "Blocked Track",
        "policy": "BLOCK",
        "streamable": true
    }))
    .unwrap();
    assert!(!blocked.can_resolve_stream);
    assert_eq!(blocked.unavailable_reason, Some(SoundCloudUnavailableReason::Blocked));

    let official_blocked = parse_track(&json!({
        "id": 9,
        "title": "Official Blocked",
        "access": "blocked"
    }))
    .unwrap();
    assert!(!official_blocked.can_resolve_stream);
    assert_eq!(official_blocked.unavailable_reason, Some(SoundCloudUnavailableReason::Blocked));
}

#[test]
fn parses_users_playlists_and_albums_fixtures() {
    let users: Value = serde_json::from_str(USERS_FIXTURE).unwrap();
    let user_page = parse_search_page(
        SoundCloudSearchKind::Users,
        &users,
        "artist",
        0,
        25,
        SoundCloudBackendKind::Unofficial,
    )
    .unwrap();
    assert_eq!(user_page.items.len(), 2);
    assert!(!user_page.has_more);
    let SoundCloudSearchItem::User(user) = &user_page.items[0] else {
        panic!("expected user");
    };
    assert_eq!(user.username, "artist_one");
    assert_eq!(user.verified, Some(true));

    let playlists: Value = serde_json::from_str(PLAYLISTS_FIXTURE).unwrap();
    let playlist_page = parse_search_page(
        SoundCloudSearchKind::Playlists,
        &playlists,
        "set",
        0,
        25,
        SoundCloudBackendKind::Unofficial,
    )
    .unwrap();
    let SoundCloudSearchItem::Playlist(playlist) = &playlist_page.items[0] else {
        panic!("expected playlist");
    };
    assert_eq!(playlist.id, "55");
    assert!(!playlist.is_album);
    assert_eq!(playlist.owner_name.as_deref(), Some("curator"));
    assert_eq!(playlist.tracks.len(), 1);
    assert_eq!(playlist.tracks[0].position, 0);

    let albums: Value = serde_json::from_str(ALBUMS_FIXTURE).unwrap();
    let album_page = parse_search_page(
        SoundCloudSearchKind::Albums,
        &albums,
        "album",
        0,
        25,
        SoundCloudBackendKind::Unofficial,
    )
    .unwrap();
    let SoundCloudSearchItem::Playlist(album) = &album_page.items[0] else {
        panic!("expected album playlist");
    };
    assert!(album.is_album);

    let parsed_user = parse_user(&json!({ "id": 3, "username": "u" })).unwrap();
    assert_eq!(parsed_user.urn, "soundcloud:users:3");
    let parsed_playlist = parse_playlist(&json!({ "id": 4, "title": "P" })).unwrap();
    assert_eq!(parsed_playlist.urn, "soundcloud:playlists:4");
}

#[test]
fn handles_empty_results_and_invalid_next_href() {
    let empty = parse_search_page(
        SoundCloudSearchKind::Tracks,
        &json!({ "collection": [] }),
        "nothing",
        0,
        25,
        SoundCloudBackendKind::Official,
    )
    .unwrap();
    assert!(empty.items.is_empty());
    assert!(!empty.has_more);
    assert_eq!(empty.next_offset, None);
    assert_eq!(empty.skipped, 0);

    let bad_next = parse_search_page(
        SoundCloudSearchKind::Tracks,
        &json!({
            "collection": [],
            "next_href": "https://evil.example/next"
        }),
        "q",
        0,
        25,
        SoundCloudBackendKind::Official,
    );
    assert_eq!(bad_next, Err(SoundCloudError::UnexpectedResponse));
}

#[test]
fn parses_official_collection_shape_without_total() {
    let value = json!({
        "collection": [
            { "id": 10, "title": "Official One", "access": "playable" }
        ]
    });
    let page = parse_search_page(
        SoundCloudSearchKind::Tracks,
        &value,
        "q",
        0,
        25,
        SoundCloudBackendKind::Official,
    )
    .unwrap();
    assert_eq!(page.items.len(), 1);
    assert_eq!(page.total, None);
    assert!(!page.has_more);
}

#[tokio::test]
async fn official_search_builds_request_and_parses_page() {
    let official_tracks = TRACKS_FIXTURE.replace("api-v2.soundcloud.com", "api.soundcloud.com");
    let transport = MockTransport::new(vec![ok_json(&official_tracks)]);
    let api = OfficialApi::with_default_limiter(
        SoundCloudEndpoints::default(),
        transport.clone(),
        TestSession::connected("test-access-value"),
    )
    .unwrap();
    let page = search_official(&api, SoundCloudSearchKind::Tracks, "  lofi  ", 0, 2)
        .await
        .unwrap();
    assert_eq!(page.source, SoundCloudBackendKind::Official);
    assert_eq!(page.items.len(), 2);
    let calls = transport.calls();
    assert_eq!(calls.len(), 1);
    assert!(calls[0].url.starts_with("https://api.soundcloud.com/tracks?"));
    assert!(calls[0].url.contains("q=lofi"));
    assert!(calls[0].url.contains("limit=2"));
    assert!(calls[0].url.contains("linked_partitioning=true"));
    assert!(calls[0]
        .headers
        .iter()
        .any(|(name, value)| name.eq_ignore_ascii_case("authorization") && value == "OAuth test-access-value"));
    let debug = format!("{api:?}");
    assert!(!debug.contains("test-access-value"));
}

#[tokio::test]
async fn official_no_session_and_albums_do_not_touch_network() {
    let transport = MockTransport::new(vec![]);
    let api = OfficialApi::with_default_limiter(
        SoundCloudEndpoints::default(),
        transport.clone(),
        Arc::new(NoSession),
    )
    .unwrap();
    let result = search_official(&api, SoundCloudSearchKind::Tracks, "lofi", 0, 25).await;
    assert_eq!(result, Err(SoundCloudError::NotConfigured));
    assert!(transport.calls().is_empty());

    let connected = OfficialApi::with_default_limiter(
        SoundCloudEndpoints::default(),
        transport.clone(),
        TestSession::connected("test-access-value"),
    )
    .unwrap();
    let albums = search_official(&connected, SoundCloudSearchKind::Albums, "lofi", 0, 25).await;
    assert_eq!(albums, Err(SoundCloudError::Unsupported));
    assert!(transport.calls().is_empty());
}

#[tokio::test]
async fn maps_http_errors_and_retry_after() {
    let transport = MockTransport::new(vec![
        Ok(HttpResponse {
            status: 429,
            retry_after_sec: Some(30),
            body: String::new(),
        }),
        Ok(HttpResponse {
            status: 404,
            retry_after_sec: None,
            body: String::new(),
        }),
        Ok(HttpResponse {
            status: 503,
            retry_after_sec: None,
            body: String::new(),
        }),
    ]);
    let api = OfficialApi::with_default_limiter(
        SoundCloudEndpoints::default(),
        transport,
        TestSession::connected("test-access-value"),
    )
    .unwrap();
    assert_eq!(
        search_official(&api, SoundCloudSearchKind::Tracks, "lofi", 0, 25).await,
        Err(SoundCloudError::RateLimited {
            retry_after_sec: Some(30)
        })
    );
    assert_eq!(
        search_official(&api, SoundCloudSearchKind::Tracks, "lofi", 0, 25).await,
        Err(SoundCloudError::NotFound)
    );
    assert_eq!(
        search_official(&api, SoundCloudSearchKind::Tracks, "lofi", 0, 25).await,
        Err(SoundCloudError::HttpStatus { status: 503 })
    );
}

#[tokio::test]
async fn web_v2_is_explicit_and_sends_client_id_only_when_supplied() {
    let transport = MockTransport::new(vec![ok_json(ALBUMS_FIXTURE)]);
    let api = WebApiV2::with_default_limiter(
        SoundCloudEndpoints::default(),
        transport.clone(),
        test_client_id(),
    )
    .unwrap();
    let page = api
        .search(&SearchRequest {
            kind: SoundCloudSearchKind::Albums,
            query: "album".to_string(),
            offset: 0,
            limit: 25,
        })
        .await
        .unwrap();
    assert_eq!(page.source, SoundCloudBackendKind::Unofficial);
    assert_eq!(api.capabilities().search_albums, true);
    let calls = transport.calls();
    assert_eq!(calls.len(), 1);
    assert!(calls[0].url.starts_with("https://api-v2.soundcloud.com/search/albums?"));
    assert!(calls[0].url.contains("client_id="));
    assert!(!calls[0]
        .headers
        .iter()
        .any(|(name, _)| name.eq_ignore_ascii_case("authorization")));
    let debug = format!("{api:?}");
    assert!(!debug.contains(&"A".repeat(32)));

    let unavailable_transport = MockTransport::new(vec![]);
    let unavailable = WebApiV2::with_default_limiter(
        SoundCloudEndpoints::default(),
        unavailable_transport.clone(),
        Arc::new(UnavailableClientId),
    )
    .unwrap();
    let result = unavailable
        .search(&SearchRequest {
            kind: SoundCloudSearchKind::Tracks,
            query: "lofi".to_string(),
            offset: 0,
            limit: 25,
        })
        .await;
    assert_eq!(result, Err(SoundCloudError::ClientIdUnavailable));
    assert!(unavailable_transport.calls().is_empty());
}

struct MockCatalogApi {
    calls: Mutex<Vec<SearchRequest>>,
    result: Result<kay_shell_lib::soundcloud::models::SoundCloudSearchPage, SoundCloudError>,
}

#[async_trait]
impl SoundCloudApi for MockCatalogApi {
    fn backend_kind(&self) -> SoundCloudBackendKind {
        SoundCloudBackendKind::Official
    }

    fn capabilities(&self) -> kay_shell_lib::soundcloud::models::SoundCloudCapabilities {
        kay_shell_lib::soundcloud::models::SoundCloudCapabilities::official()
    }

    async fn search(
        &self,
        request: &SearchRequest,
    ) -> Result<kay_shell_lib::soundcloud::models::SoundCloudSearchPage, SoundCloudError> {
        self.calls.lock().unwrap().push(request.clone());
        self.result.clone()
    }
}

#[tokio::test]
async fn provider_validates_query_and_exposes_safe_status() {
    let official_tracks = TRACKS_FIXTURE.replace("api-v2.soundcloud.com", "api.soundcloud.com");
    let page = parse_search_page(
        SoundCloudSearchKind::Tracks,
        &serde_json::from_str::<Value>(&official_tracks).unwrap(),
        "lofi",
        0,
        2,
        SoundCloudBackendKind::Official,
    )
    .unwrap();
    let api = Arc::new(MockCatalogApi {
        calls: Mutex::new(Vec::new()),
        result: Ok(page.clone()),
    });
    let provider = SoundCloudProvider::with_api(api.clone());
    assert_eq!(
        provider.search(SoundCloudSearchKind::Tracks, "   ", 0, 25).await,
        Err(SoundCloudError::EmptyQuery)
    );
    assert!(api.calls.lock().unwrap().is_empty());
    let result = provider
        .search(SoundCloudSearchKind::Tracks, "lofi", 0, 2)
        .await
        .unwrap();
    assert_eq!(result.items.len(), 2);
    assert_eq!(api.calls.lock().unwrap().len(), 1);
    let status = provider.status();
    assert_eq!(status.backend, Some(SoundCloudBackendKind::Official));
    assert!(status.connected);
    assert!(!status.unofficial_enabled);
    assert_eq!(status.blocking_reason, None);
}

#[tokio::test]
async fn provider_status_is_dynamic_and_blocked_until_session_exists() {
    let store = Arc::new(MemorySoundCloudStore::new());
    let session = Arc::new(SoundCloudSessionManager::new(store.clone()));
    let provider = SoundCloudProvider::from_session(session.clone()).expect("provider");
    let status = provider.status();
    assert_eq!(status.backend, Some(SoundCloudBackendKind::Official));
    assert!(!status.official_configured);
    assert!(!status.connected);
    assert!(!status.unofficial_enabled);
    assert!(!status.session_expired);
    assert_eq!(status.blocking_reason.as_deref(), Some("official_oauth_required"));
    assert_eq!(
        provider
            .search(SoundCloudSearchKind::Tracks, "lofi", 0, 25)
            .await,
        Err(SoundCloudError::NotConnected)
    );

    session
        .save_app_credentials(
            &kay_shell_lib::soundcloud::SoundCloudAppCredentials::new(
                "id",
                "secret",
                Some("http://127.0.0.1:8765/callback".to_string()),
            )
            .unwrap(),
        )
        .unwrap();
    let future = 4_102_444_800u64;
    session
        .save_session(
            &SoundCloudSession::new(
                "provider-access-token",
                Some("provider-refresh-token".to_string()),
                Some(future),
                Some("Bearer".to_string()),
                Some("user-1".to_string()),
                1_000,
            )
            .with_account_name("tester"),
        )
        .unwrap();
    let connected = provider.status();
    assert!(connected.official_configured);
    assert!(connected.connected);
    assert!(!connected.session_expired);
    assert_eq!(connected.blocking_reason, None);
    assert_eq!(connected.account_id.as_deref(), Some("user-1"));
    assert_eq!(connected.account_name.as_deref(), Some("tester"));
    assert!(connected.token_expires_in_sec.is_some());

    session
        .save_session(&SoundCloudSession::new(
            "expired-token",
            Some("refresh".to_string()),
            Some(1),
            Some("Bearer".to_string()),
            Some("user-1".to_string()),
            1,
        ))
        .unwrap();
    let expired = provider.status();
    assert!(expired.connected == false);
    assert!(expired.session_expired);
    assert_eq!(expired.blocking_reason.as_deref(), Some("oauth_session_expired"));

    session.clear_session().unwrap();
    let cleared = provider.status();
    assert!(!cleared.connected);
    assert_eq!(cleared.blocking_reason.as_deref(), Some("official_oauth_required"));
    let _ = store;
}
