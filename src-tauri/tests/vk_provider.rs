//! Mocked tests for the read-only VK provider (no real network/VK calls).

use async_trait::async_trait;
use std::collections::VecDeque;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

use kay_shell_lib::vk::{
    ResolvedStream, StreamFormat, StreamProbe, VkApi, VkError, VkProvider, VkSessionProvider,
    VkTrackRef,
};
use serde_json::{Value, json};

struct MockSession {
    queue: Mutex<VecDeque<Result<String, VkError>>>,
    current: Mutex<Option<Result<String, VkError>>>,
    force_calls: Mutex<Vec<bool>>,
}

impl MockSession {
    fn new(queue: Vec<Result<String, VkError>>) -> Arc<Self> {
        Arc::new(Self {
            queue: Mutex::new(VecDeque::from(queue)),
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
            .queue
            .lock()
            .unwrap()
            .pop_front()
            .unwrap_or(Err(VkError::NotConnected));
        *self.current.lock().unwrap() = Some(next.clone());
        next
    }
}

struct MockApi {
    search: Mutex<VecDeque<Result<Value, VkError>>>,
    by_id: Mutex<VecDeque<Result<Option<Value>, VkError>>>,
    library: Mutex<VecDeque<Result<Value, VkError>>>,
    probe: Mutex<VecDeque<Result<StreamProbe, VkError>>>,
    search_calls: AtomicUsize,
    by_id_calls: AtomicUsize,
    library_calls: Mutex<Vec<(u32, u32)>>,
    probe_calls: AtomicUsize,
    probe_urls: Mutex<Vec<String>>,
}

impl MockApi {
    fn new() -> Arc<Self> {
        Arc::new(Self {
            search: Mutex::new(VecDeque::new()),
            by_id: Mutex::new(VecDeque::new()),
            library: Mutex::new(VecDeque::new()),
            probe: Mutex::new(VecDeque::new()),
            search_calls: AtomicUsize::new(0),
            by_id_calls: AtomicUsize::new(0),
            library_calls: Mutex::new(Vec::new()),
            probe_calls: AtomicUsize::new(0),
            probe_urls: Mutex::new(Vec::new()),
        })
    }

    fn push_search(&self, result: Result<Value, VkError>) {
        self.search.lock().unwrap().push_back(result);
    }

    fn push_by_id(&self, result: Result<Option<Value>, VkError>) {
        self.by_id.lock().unwrap().push_back(result);
    }

    fn push_library(&self, result: Result<Value, VkError>) {
        self.library.lock().unwrap().push_back(result);
    }

    fn library_calls(&self) -> Vec<(u32, u32)> {
        self.library_calls.lock().unwrap().clone()
    }

    fn push_probe(&self, result: Result<StreamProbe, VkError>) {
        self.probe.lock().unwrap().push_back(result);
    }

    fn probe_urls(&self) -> Vec<String> {
        self.probe_urls.lock().unwrap().clone()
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
        self.search_calls.fetch_add(1, Ordering::SeqCst);
        self.search
            .lock()
            .unwrap()
            .pop_front()
            .unwrap_or(Err(VkError::UnexpectedResponse))
    }

    async fn audio_get_by_id(
        &self,
        _access_token: &str,
        _owner_id: i64,
        _audio_id: i64,
    ) -> Result<Option<Value>, VkError> {
        self.by_id_calls.fetch_add(1, Ordering::SeqCst);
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

    async fn probe_stream(&self, url: &str) -> Result<StreamProbe, VkError> {
        self.probe_calls.fetch_add(1, Ordering::SeqCst);
        self.probe_urls.lock().unwrap().push(url.to_string());
        self.probe
            .lock()
            .unwrap()
            .pop_front()
            .unwrap_or(Err(VkError::StreamUnavailable))
    }
}

fn audio_fixture(owner_id: i64, id: i64, url: &str) -> Value {
    json!({
        "id": id,
        "owner_id": owner_id,
        "title": "Radioactive",
        "artist": "Imagine Dragons",
        "duration": 188,
        "url": url,
        "has_lyrics": true,
        "is_explicit": false,
        "main_artists": [{"id": "999", "name": "Imagine Dragons"}],
        "thumb": {"photo_300": "https://img.example/300.jpg"},
        "album": {"id": 77, "owner_id": 5, "title": "Night Visions"}
    })
}

fn mp3_probe() -> StreamProbe {
    StreamProbe {
        status: 206,
        content_type: Some("audio/mpeg".to_string()),
        content_length: Some(2048),
        content_range: Some("bytes 0-2047/7505501".to_string()),
        accept_ranges: Some("bytes".to_string()),
        first_bytes: b"ID3\x04\x00".to_vec(),
    }
}

fn provider(
    api: Arc<MockApi>,
    tokens: Vec<Result<String, VkError>>,
) -> (VkProvider, Arc<MockSession>) {
    let session = MockSession::new(tokens);
    let provider = VkProvider::new(api.clone(), session.clone());
    (provider, session)
}

#[tokio::test]
async fn search_returns_normalized_tracks() {
    let api = MockApi::new();
    let url = "https://psv4.vkuseraudio.ru/a/b/file.mp3?siren=1";
    api.push_search(Ok(json!({
        "count": 1,
        "items": [audio_fixture(123, 456, url)]
    })));
    let (provider, session) = provider(api.clone(), vec![Ok("test-token".to_string())]);
    let page = provider.search("  Imagine Dragons ", 10).await.unwrap();
    assert_eq!(page.total, Some(1));
    assert_eq!(page.offset, 10);
    assert_eq!(page.tracks.len(), 1);
    let track = &page.tracks[0];
    assert_eq!(track.provider_id, "vk");
    assert_eq!(track.id, "123:456");
    assert_eq!(track.title, "Radioactive");
    assert_eq!(track.artist.as_deref(), Some("Imagine Dragons"));
    assert_eq!(track.artists[0].name, "Imagine Dragons");
    assert_eq!(track.duration_sec, Some(188));
    assert_eq!(track.has_lyrics, Some(true));
    assert_eq!(track.explicit, Some(false));
    assert!(track.album.is_some());
    assert_eq!(
        track.artwork_url.as_deref(),
        Some("https://img.example/300.jpg")
    );
    assert!(track.can_resolve_stream);
    assert_eq!(api.search_calls.load(Ordering::SeqCst), 1);
    assert_eq!(session.force_calls(), vec![false]);
}

#[tokio::test]
async fn search_empty_result_is_ok() {
    let api = MockApi::new();
    api.push_search(Ok(json!({"count": 0, "items": []})));
    let (provider, _) = provider(api, vec![Ok("test-token".to_string())]);
    let page = provider.search("nothing", 0).await.unwrap();
    assert_eq!(page.total, Some(0));
    assert!(page.tracks.is_empty());
}

#[tokio::test]
async fn search_rejects_empty_query_without_network() {
    let api = MockApi::new();
    let (provider, session) = provider(api.clone(), vec![]);
    assert_eq!(provider.search("   ", 0).await, Err(VkError::EmptyQuery));
    assert_eq!(api.search_calls.load(Ordering::SeqCst), 0);
    assert!(session.force_calls().is_empty());
}

#[tokio::test]
async fn search_refreshes_token_once_on_auth_error() {
    let api = MockApi::new();
    api.push_search(Err(VkError::AuthorizationFailed));
    api.push_search(Ok(json!({"count": 0, "items": []})));
    let (provider, session) = provider(
        api.clone(),
        vec![Ok("test-token".to_string()), Ok("test-token".to_string())],
    );
    let page = provider.search("q", 0).await.unwrap();
    assert!(page.tracks.is_empty());
    assert_eq!(api.search_calls.load(Ordering::SeqCst), 2);
    assert_eq!(session.force_calls(), vec![false, true]);
}

#[tokio::test]
async fn search_returns_auth_error_after_one_refresh() {
    let api = MockApi::new();
    api.push_search(Err(VkError::AuthorizationFailed));
    api.push_search(Err(VkError::AuthorizationFailed));
    let (provider, session) = provider(
        api.clone(),
        vec![Ok("test-token".to_string()), Ok("test-token".to_string())],
    );
    assert_eq!(
        provider.search("q", 0).await,
        Err(VkError::AuthorizationFailed)
    );
    assert_eq!(api.search_calls.load(Ordering::SeqCst), 2);
    assert_eq!(session.force_calls(), vec![false, true]);
}

#[tokio::test]
async fn resolve_stream_returns_mp3_and_redacts_debug() {
    let api = MockApi::new();
    let url = "https://psv4.vkuseraudio.ru/very-secret-path/file.mp3?siren=1";
    api.push_by_id(Ok(Some(audio_fixture(123, 456, url))));
    api.push_probe(Ok(mp3_probe()));
    let (provider, _) = provider(api.clone(), vec![Ok("test-token".to_string())]);
    let stream: ResolvedStream = provider.resolve_stream_by_id("123:456").await.unwrap();
    assert_eq!(stream.provider_id, "vk");
    assert_eq!(stream.track_id, "123:456");
    assert_eq!(stream.format, StreamFormat::Mp3);
    assert_eq!(stream.format.as_str(), "mp3");
    assert_eq!(stream.content_type.as_deref(), Some("audio/mpeg"));
    assert_eq!(stream.uri, url);
    assert_eq!(stream.track.title, "Radioactive");
    let debug = format!("{:?}", stream);
    assert!(debug.contains("[redacted]"));
    assert!(!debug.contains("very-secret-path"));
    assert!(!debug.contains("file.mp3"));
    assert_eq!(api.by_id_calls.load(Ordering::SeqCst), 1);
    assert_eq!(api.probe_calls.load(Ordering::SeqCst), 1);
}

#[tokio::test]
async fn resolve_stream_rejects_foreign_url_before_probe() {
    let api = MockApi::new();
    api.push_by_id(Ok(Some(audio_fixture(
        123,
        456,
        "https://evil.example.com/file.mp3",
    ))));
    let (provider, _) = provider(api.clone(), vec![Ok("test-token".to_string())]);
    assert_eq!(
        provider
            .resolve_stream(&VkTrackRef::parse("123:456").unwrap())
            .await,
        Err(VkError::InvalidStreamUrl)
    );
    assert_eq!(api.probe_calls.load(Ordering::SeqCst), 0);
}

#[tokio::test]
async fn resolve_stream_refreshes_expired_url_once() {
    let api = MockApi::new();
    let url_one = "https://psv4.vkuseraudio.ru/old/file.mp3?siren=1";
    let url_two = "https://cs9-5v4.vkuseraudio.ru/new/file.mp3?siren=1";
    api.push_by_id(Ok(Some(audio_fixture(123, 456, url_one))));
    api.push_by_id(Ok(Some(audio_fixture(123, 456, url_two))));
    api.push_probe(Err(VkError::StreamExpired { status: 403 }));
    api.push_probe(Ok(mp3_probe()));
    let (provider, _) = provider(api.clone(), vec![Ok("test-token".to_string())]);
    let stream = provider.resolve_stream_by_id("123:456").await.unwrap();
    assert_eq!(stream.uri, url_two);
    assert_eq!(api.by_id_calls.load(Ordering::SeqCst), 2);
    assert_eq!(api.probe_calls.load(Ordering::SeqCst), 2);
    assert_eq!(
        api.probe_urls(),
        vec![url_one.to_string(), url_two.to_string()]
    );
}

#[tokio::test]
async fn resolve_stream_stops_after_two_expired_attempts() {
    for status in [403_u16, 404, 410] {
        let api = MockApi::new();
        let url = "https://psv4.vkuseraudio.ru/old/file.mp3?siren=1";
        api.push_by_id(Ok(Some(audio_fixture(123, 456, url))));
        api.push_by_id(Ok(Some(audio_fixture(123, 456, url))));
        api.push_probe(Err(VkError::StreamExpired { status }));
        api.push_probe(Err(VkError::StreamExpired { status }));
        let (provider, _) = provider(api.clone(), vec![Ok("test-token".to_string())]);
        assert_eq!(
            provider.resolve_stream_by_id("123:456").await,
            Err(VkError::StreamExpired { status })
        );
        assert_eq!(api.by_id_calls.load(Ordering::SeqCst), 2);
        assert_eq!(api.probe_calls.load(Ordering::SeqCst), 2);
    }
}

#[tokio::test]
async fn resolve_stream_unsupported_hls_is_safe_and_not_retried() {
    let api = MockApi::new();
    let url = "https://psv4.vkuseraudio.ru/video/index.m3u8?siren=1";
    api.push_by_id(Ok(Some(audio_fixture(123, 456, url))));
    api.push_probe(Ok(StreamProbe {
        status: 200,
        content_type: Some("application/vnd.apple.mpegurl".to_string()),
        content_length: None,
        content_range: None,
        accept_ranges: None,
        first_bytes: b"#EXTM3U".to_vec(),
    }));
    let (provider, _) = provider(api.clone(), vec![Ok("test-token".to_string())]);
    let err = provider.resolve_stream_by_id("123:456").await.unwrap_err();
    assert_eq!(
        err,
        VkError::UnsupportedStreamFormat {
            format: "hls".to_string()
        }
    );
    assert_eq!(api.by_id_calls.load(Ordering::SeqCst), 1);
    assert_eq!(api.probe_calls.load(Ordering::SeqCst), 1);
    assert!(!format!("{} {:?}", err, err).contains("https://"));
}

#[tokio::test]
async fn resolve_stream_not_found_and_invalid_id() {
    let api = MockApi::new();
    api.push_by_id(Ok(None));
    let (provider, _) = provider(api.clone(), vec![Ok("test-token".to_string())]);
    assert_eq!(
        provider.resolve_stream_by_id("123:456").await,
        Err(VkError::TrackNotFound)
    );
    assert_eq!(
        provider.resolve_stream_by_id("bad").await,
        Err(VkError::InvalidTrackRef)
    );
}

#[tokio::test]
async fn resolve_stream_missing_url_is_safe() {
    let api = MockApi::new();
    let mut fixture = audio_fixture(123, 456, "");
    fixture.as_object_mut().unwrap().remove("url");
    api.push_by_id(Ok(Some(fixture)));
    let (provider, _) = provider(api.clone(), vec![Ok("test-token".to_string())]);
    assert_eq!(
        provider.resolve_stream_by_id("123:456").await,
        Err(VkError::StreamUnavailable)
    );
    assert_eq!(api.probe_calls.load(Ordering::SeqCst), 0);
}

#[tokio::test]
async fn errors_and_debug_output_contain_no_secrets() {
    let errors = [
        VkError::NotConnected,
        VkError::SessionExpired,
        VkError::AuthorizationFailed,
        VkError::RateLimited,
        VkError::CaptchaRequired,
        VkError::WebTokenRejected,
        VkError::Transport,
        VkError::InvalidStreamUrl,
        VkError::StreamExpired { status: 403 },
        VkError::UnsupportedStreamFormat {
            format: "hls".to_string(),
        },
    ];
    for error in errors {
        let rendered = format!("{} | {:?}", error, error);
        assert!(!rendered.contains("vk1."));
        assert!(!rendered.contains("remixsid"));
        assert!(!rendered.contains("file.mp3"));
    }
}

#[tokio::test]
async fn resolve_stream_refreshes_token_on_auth_error() {
    let api = MockApi::new();
    let url = "https://psv4.vkuseraudio.ru/file.mp3?siren=1";
    api.push_by_id(Err(VkError::AuthorizationFailed));
    api.push_by_id(Ok(Some(audio_fixture(123, 456, url))));
    api.push_probe(Ok(mp3_probe()));
    let (provider, session) = provider(
        api.clone(),
        vec![
            Ok("test-token-1".to_string()),
            Ok("test-token-2".to_string()),
        ],
    );
    let stream = provider.resolve_stream_by_id("123:456").await.unwrap();
    assert_eq!(stream.format, StreamFormat::Mp3);
    assert_eq!(api.by_id_calls.load(Ordering::SeqCst), 2);
    assert_eq!(session.force_calls(), vec![false, true]);
}

#[tokio::test]
async fn resolve_stream_http_500_is_not_retried() {
    let api = MockApi::new();
    let url = "https://psv4.vkuseraudio.ru/file.mp3?siren=1";
    api.push_by_id(Ok(Some(audio_fixture(123, 456, url))));
    api.push_probe(Err(VkError::StreamHttpStatus { status: 500 }));
    let (provider, _) = provider(api.clone(), vec![Ok("test-token".to_string())]);
    assert_eq!(
        provider.resolve_stream_by_id("123:456").await,
        Err(VkError::StreamHttpStatus { status: 500 })
    );
    assert_eq!(api.by_id_calls.load(Ordering::SeqCst), 1);
    assert_eq!(api.probe_calls.load(Ordering::SeqCst), 1);
}

#[tokio::test]
async fn concurrent_searches_use_shared_runtime_without_panic() {
    let api = MockApi::new();
    api.push_search(Ok(json!({"count": 0, "items": []})));
    api.push_search(Ok(json!({"count": 0, "items": []})));
    let (provider, _session) = provider(api.clone(), vec![Ok("test-token".to_string())]);
    let (first, second) = tokio::join!(provider.search("a", 0), provider.search("b", 1));
    assert!(first.is_ok(), "first concurrent search failed");
    assert!(second.is_ok(), "second concurrent search failed");
    assert_eq!(api.search_calls.load(Ordering::SeqCst), 2);
}

#[tokio::test]
async fn library_page_returns_personal_tracks_and_passes_pagination() {
    let api = MockApi::new();
    api.push_library(Ok(json!({
        "count": 7,
        "items": [
            audio_fixture(111, 1, "https://psv4.vkuseraudio.ru/a/one.mp3?siren=1"),
            {"id": 2, "owner_id": 111, "title": "No URL", "duration": 12},
            {"bad": true}
        ]
    })));
    let (provider, session) = provider(api.clone(), vec![Ok("test-token".to_string())]);
    let page = provider.library_page(100, 50).await.unwrap();
    assert_eq!(page.offset, 100);
    assert_eq!(page.total, Some(7));
    assert_eq!(page.tracks.len(), 2);
    assert_eq!(page.skipped, 1);
    assert_eq!(page.tracks[0].id, "111:1");
    assert!(page.tracks[0].can_resolve_stream);
    assert_eq!(page.tracks[1].id, "111:2");
    assert!(!page.tracks[1].can_resolve_stream);
    assert_eq!(api.library_calls(), vec![(100, 50)]);
    assert_eq!(session.force_calls(), vec![false]);
}

#[tokio::test]
async fn library_page_refreshes_token_once_on_auth_error() {
    let api = MockApi::new();
    api.push_library(Err(VkError::AuthorizationFailed));
    api.push_library(Ok(json!({"count": 0, "items": []})));
    let (provider, session) = provider(
        api.clone(),
        vec![Ok("test-token".to_string()), Ok("test-token".to_string())],
    );
    let page = provider.library_page(0, 100).await.unwrap();
    assert!(page.tracks.is_empty());
    assert_eq!(api.library_calls(), vec![(0, 100), (0, 100)]);
    assert_eq!(session.force_calls(), vec![false, true]);
}
