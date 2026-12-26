//! SC-02C/SC-02D mocked token-lifecycle tests: refresh rotation, atomic
//! persistence, single-flight refresh, automatic/forced refresh, error
//! handling, disconnect races and provider integration.
//!
//! No real SoundCloud network, credentials, browser or Secret Service entries
//! are used. All HTTP and keyring interactions are mocked in memory.

use std::collections::VecDeque;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use async_trait::async_trait;
use serde_json::json;

use kay_shell_lib::soundcloud::api::SoundCloudApi;
use kay_shell_lib::soundcloud::api_official::OfficialApi;
use kay_shell_lib::soundcloud::error::SoundCloudError;
use kay_shell_lib::soundcloud::http::{
    HttpResponse, RateLimitConfig, RateLimiter, SoundCloudEndpoints, SoundCloudTransport,
};
use kay_shell_lib::soundcloud::models::SoundCloudSearchKind;
use kay_shell_lib::soundcloud::oauth::{
    OAuthTokens, SoundCloudOAuthClient, disconnect_and_clear,
};
use kay_shell_lib::soundcloud::provider::SoundCloudProvider;
use kay_shell_lib::soundcloud::session::{
    MemorySoundCloudStore, MemoryStoreFailure, REFRESH_SKEW_SECS, SoundCloudAppCredentials,
    SoundCloudSession, SoundCloudSessionManager, SoundCloudTokenRefresher,
};

fn now_unix() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_secs()
}

fn tokens(access: &str, refresh: &str, expires_in: Option<u64>, scope: Option<&str>) -> OAuthTokens {
    OAuthTokens {
        access_token: access.to_string(),
        refresh_token: Some(refresh.to_string()),
        expires_in,
        token_type: Some("Bearer".to_string()),
        scope: scope.map(str::to_string),
    }
}

fn credentials() -> SoundCloudAppCredentials {
    SoundCloudAppCredentials::new(
        "TEST-CLIENT-ID",
        "TEST-CLIENT-SECRET",
        Some("http://127.0.0.1:8765/callback".to_string()),
    )
    .unwrap()
}

fn session(access: &str, refresh: Option<&str>, expires_at: Option<u64>) -> SoundCloudSession {
    SoundCloudSession::new(
        access,
        refresh.map(str::to_string),
        expires_at,
        Some("Bearer".to_string()),
        Some("user-123".to_string()),
        now_unix().saturating_sub(3_600),
    )
}

struct MockRefresher {
    responses: Mutex<VecDeque<Result<OAuthTokens, SoundCloudError>>>,
    calls: AtomicUsize,
    inputs: Mutex<Vec<(String, String, String)>>,
    delay: Option<Duration>,
}

impl MockRefresher {
    fn new(responses: Vec<Result<OAuthTokens, SoundCloudError>>) -> Arc<Self> {
        Arc::new(Self {
            responses: Mutex::new(VecDeque::from(responses)),
            calls: AtomicUsize::new(0),
            inputs: Mutex::new(Vec::new()),
            delay: None,
        })
    }

    fn delayed(
        responses: Vec<Result<OAuthTokens, SoundCloudError>>,
        delay: Duration,
    ) -> Arc<Self> {
        Arc::new(Self {
            responses: Mutex::new(VecDeque::from(responses)),
            calls: AtomicUsize::new(0),
            inputs: Mutex::new(Vec::new()),
            delay: Some(delay),
        })
    }

    fn calls(&self) -> usize {
        self.calls.load(Ordering::SeqCst)
    }
}

#[async_trait]
impl SoundCloudTokenRefresher for MockRefresher {
    async fn refresh(
        &self,
        credentials: &SoundCloudAppCredentials,
        refresh_token: &str,
    ) -> Result<OAuthTokens, SoundCloudError> {
        self.calls.fetch_add(1, Ordering::SeqCst);
        self.inputs.lock().unwrap().push((
            credentials.client_id.clone(),
            credentials.client_secret.clone(),
            refresh_token.to_string(),
        ));
        if let Some(delay) = self.delay {
            tokio::time::sleep(delay).await;
        }
        self.responses
            .lock()
            .unwrap()
            .pop_front()
            .unwrap_or(Err(SoundCloudError::Transport))
    }
}

fn manager_with(
    refresher: Arc<MockRefresher>,
    initial: SoundCloudSession,
) -> (Arc<MemorySoundCloudStore>, Arc<SoundCloudSessionManager>) {
    let store = Arc::new(MemorySoundCloudStore::new());
    let manager = Arc::new(SoundCloudSessionManager::with_refresher(store.clone(), refresher));
    manager.save_app_credentials(&credentials()).unwrap();
    manager.save_session(&initial).unwrap();
    (store, manager)
}

#[derive(Debug, Clone)]
struct CapturedCall {
    method: String,
    url: String,
    headers: Vec<(String, String)>,
    body: Option<String>,
}

struct MockTransport {
    responses: Mutex<VecDeque<Result<HttpResponse, SoundCloudError>>>,
    calls: Mutex<Vec<CapturedCall>>,
}

impl MockTransport {
    fn new(responses: Vec<Result<HttpResponse, SoundCloudError>>) -> Arc<Self> {
        Arc::new(Self {
            responses: Mutex::new(VecDeque::from(responses)),
            calls: Mutex::new(Vec::new()),
        })
    }

    fn calls(&self) -> Vec<CapturedCall> {
        self.calls.lock().unwrap().clone()
    }

    fn next_response(&self) -> Result<HttpResponse, SoundCloudError> {
        self.responses
            .lock()
            .unwrap()
            .pop_front()
            .unwrap_or(Err(SoundCloudError::Transport))
    }
}

#[async_trait]
impl SoundCloudTransport for MockTransport {
    async fn get(
        &self,
        url: &str,
        headers: &[(String, String)],
    ) -> Result<HttpResponse, SoundCloudError> {
        self.calls.lock().unwrap().push(CapturedCall {
            method: "GET".to_string(),
            url: url.to_string(),
            headers: headers.to_vec(),
            body: None,
        });
        self.next_response()
    }

    async fn post_form(
        &self,
        url: &str,
        headers: &[(String, String)],
        body: &str,
    ) -> Result<HttpResponse, SoundCloudError> {
        self.calls.lock().unwrap().push(CapturedCall {
            method: "POST_FORM".to_string(),
            url: url.to_string(),
            headers: headers.to_vec(),
            body: Some(body.to_string()),
        });
        self.next_response()
    }

    async fn post_empty(
        &self,
        url: &str,
        headers: &[(String, String)],
    ) -> Result<HttpResponse, SoundCloudError> {
        self.calls.lock().unwrap().push(CapturedCall {
            method: "POST_EMPTY".to_string(),
            url: url.to_string(),
            headers: headers.to_vec(),
            body: None,
        });
        self.next_response()
    }
}

fn ok(status: u16, body: &str) -> Result<HttpResponse, SoundCloudError> {
    Ok(HttpResponse {
        status,
        retry_after_sec: None,
        body: body.to_string(),
    })
}

fn token_response(access: &str, refresh: &str, expires_in: u64, scope: &str) -> String {
    json!({
        "access_token": access,
        "refresh_token": refresh,
        "expires_in": expires_in,
        "token_type": "Bearer",
        "scope": scope
    })
    .to_string()
}

fn oauth_client(transport: Arc<MockTransport>) -> SoundCloudOAuthClient {
    SoundCloudOAuthClient::new(
        transport,
        RateLimiter::new(RateLimitConfig {
            capacity: 100.0,
            refill_per_sec: 100.0,
        }),
    )
}

#[tokio::test]
async fn refresh_token_exchange_posts_expected_form_and_parses_scope() {
    let transport = MockTransport::new(vec![ok(
        200,
        &token_response("NEW-ACCESS", "NEW-REFRESH", 3600, "non-expiring"),
    )]);
    let client = oauth_client(transport.clone());
    let result = client
        .refresh_tokens(&credentials(), "OLD-REFRESH")
        .await
        .unwrap();
    assert_eq!(result.access_token, "NEW-ACCESS");
    assert_eq!(result.refresh_token.as_deref(), Some("NEW-REFRESH"));
    assert_eq!(result.expires_in, Some(3600));
    assert_eq!(result.scope.as_deref(), Some("non-expiring"));
    let calls = transport.calls();
    assert_eq!(calls.len(), 1);
    assert_eq!(calls[0].method, "POST_FORM");
    assert_eq!(calls[0].url, "https://secure.soundcloud.com/oauth/token");
    let body = calls[0].body.clone().unwrap();
    assert!(body.contains("grant_type=refresh_token"));
    assert!(body.contains("client_id=TEST-CLIENT-ID"));
    assert!(body.contains("client_secret=TEST-CLIENT-SECRET"));
    assert!(body.contains("refresh_token=OLD-REFRESH"));
    assert!(!body.contains("code_verifier"));
    // Safe debug never exposes tokens.
    let debug = format!("{result:?}");
    assert!(!debug.contains("NEW-ACCESS"));
    assert!(!debug.contains("NEW-REFRESH"));
}

#[tokio::test]
async fn automatic_refresh_rotates_tokens_and_persists_new_pair() {
    let now = now_unix();
    let refresher = MockRefresher::new(vec![Ok(tokens(
        "ROTATED-ACCESS",
        "ROTATED-REFRESH",
        Some(3600),
        Some("scope-x"),
    ))]);
    let (_store, manager) = manager_with(
        refresher.clone(),
        session("OLD-ACCESS", Some("OLD-REFRESH"), Some(now + 60)),
    );
    let access = manager.current_access_token().await.unwrap();
    assert_eq!(access, "ROTATED-ACCESS");
    assert_eq!(refresher.calls(), 1);
    let input = refresher.inputs.lock().unwrap()[0].clone();
    assert_eq!(input.0, "TEST-CLIENT-ID");
    assert_eq!(input.1, "TEST-CLIENT-SECRET");
    assert_eq!(input.2, "OLD-REFRESH");

    let stored = manager.load_session().unwrap().unwrap();
    assert_eq!(stored.access_token, "ROTATED-ACCESS");
    assert_eq!(stored.refresh_token.as_deref(), Some("ROTATED-REFRESH"));
    assert_eq!(stored.scope.as_deref(), Some("scope-x"));
    assert_eq!(stored.account_id.as_deref(), Some("user-123"));
    assert!(stored.expires_at.unwrap() > now + REFRESH_SKEW_SECS);

    // Fresh session is not refreshed again on subsequent requests.
    assert_eq!(manager.current_access_token().await.unwrap(), "ROTATED-ACCESS");
    assert_eq!(refresher.calls(), 1);
}

#[tokio::test]
async fn expired_access_token_refreshes_automatically() {
    let now = now_unix();
    let refresher = MockRefresher::new(vec![Ok(tokens(
        "NEW-ACCESS",
        "NEW-REFRESH",
        Some(3600),
        None,
    ))]);
    let (_store, manager) = manager_with(
        refresher.clone(),
        session("OLD-ACCESS", Some("OLD-REFRESH"), Some(now - 30)),
    );
    assert_eq!(manager.current_access_token().await.unwrap(), "NEW-ACCESS");
    assert_eq!(refresher.calls(), 1);
}

#[tokio::test]
async fn fresh_token_does_not_refresh() {
    let now = now_unix();
    let refresher = MockRefresher::new(vec![Ok(tokens(
        "UNEXPECTED",
        "UNEXPECTED-REFRESH",
        Some(3600),
        None,
    ))]);
    let (_store, manager) = manager_with(
        refresher.clone(),
        session("CURRENT-ACCESS", Some("CURRENT-REFRESH"), Some(now + 3600)),
    );
    for _ in 0..5 {
        assert_eq!(
            manager.current_access_token().await.unwrap(),
            "CURRENT-ACCESS"
        );
    }
    assert_eq!(refresher.calls(), 0);
}

#[tokio::test]
async fn single_flight_refresh_runs_once_for_concurrent_callers() {
    let now = now_unix();
    let refresher = MockRefresher::delayed(
        vec![Ok(tokens(
            "SHARED-ACCESS",
            "SHARED-REFRESH",
            Some(3600),
            None,
        ))],
        Duration::from_millis(80),
    );
    let (_store, manager) = manager_with(
        refresher.clone(),
        session("OLD-ACCESS", Some("OLD-REFRESH"), Some(now + 10)),
    );
    let mut handles = Vec::new();
    for _ in 0..4 {
        let manager = manager.clone();
        handles.push(tokio::spawn(async move {
            manager.current_access_token().await.unwrap()
        }));
    }
    for handle in handles {
        assert_eq!(handle.await.unwrap(), "SHARED-ACCESS");
    }
    assert_eq!(refresher.calls(), 1);
    assert_eq!(refresher.inputs.lock().unwrap()[0].2, "OLD-REFRESH");
    let stored = manager.load_session().unwrap().unwrap();
    assert_eq!(stored.refresh_token.as_deref(), Some("SHARED-REFRESH"));
}

#[tokio::test]
async fn forced_refresh_replaces_failed_token_and_skips_if_already_replaced() {
    let now = now_unix();
    let refresher = MockRefresher::new(vec![Ok(tokens(
        "REFRESHED-ACCESS",
        "REFRESHED-REFRESH",
        Some(3600),
        None,
    ))]);
    let (_store, manager) = manager_with(
        refresher.clone(),
        session("FAILED-ACCESS", Some("OLD-REFRESH"), Some(now + 3600)),
    );
    let first = manager
        .force_refresh_access_token("FAILED-ACCESS")
        .await
        .unwrap();
    assert_eq!(first, "REFRESHED-ACCESS");
    assert_eq!(refresher.calls(), 1);

    // Another request that also saw 401 with the old token reuses the new one.
    let second = manager
        .force_refresh_access_token("FAILED-ACCESS")
        .await
        .unwrap();
    assert_eq!(second, "REFRESHED-ACCESS");
    assert_eq!(refresher.calls(), 1);
}

#[tokio::test]
async fn api_retries_once_on_401_with_refreshed_token_and_fails_on_second_401() {
    let now = now_unix();
    let fixture = include_str!("fixtures/soundcloud/search_tracks.json")
        .replace("api-v2.soundcloud.com", "api.soundcloud.com");
    let transport = MockTransport::new(vec![
        ok(401, "{\"error\":\"unauthorized\"}"),
        ok(200, &fixture),
    ]);
    let refresher = MockRefresher::new(vec![Ok(tokens(
        "NEW-API-ACCESS",
        "NEW-API-REFRESH",
        Some(3600),
        None,
    ))]);
    let (_store, manager) = manager_with(
        refresher.clone(),
        session("OLD-API-ACCESS", Some("OLD-REFRESH"), Some(now + 3600)),
    );
    let api = OfficialApi::new(
        SoundCloudEndpoints::default(),
        transport.clone(),
        manager.clone(),
        RateLimiter::new(RateLimitConfig {
            capacity: 100.0,
            refill_per_sec: 100.0,
        }),
    )
    .unwrap();
    let page = api
        .search(&kay_shell_lib::soundcloud::api::SearchRequest {
            kind: SoundCloudSearchKind::Tracks,
            query: "lofi".to_string(),
            offset: 0,
            limit: 5,
        })
        .await
        .unwrap();
    assert!(!page.items.is_empty());
    let calls = transport.calls();
    assert_eq!(calls.len(), 2);
    assert!(calls[0]
        .headers
        .contains(&("Authorization".to_string(), "OAuth OLD-API-ACCESS".to_string())));
    assert!(calls[1]
        .headers
        .contains(&("Authorization".to_string(), "OAuth NEW-API-ACCESS".to_string())));
    assert_eq!(refresher.calls(), 1);

    // Second 401 (after refresh) returns auth error and does not loop.
    let transport2 = MockTransport::new(vec![
        ok(401, "{}"),
        ok(401, "{}"),
        ok(200, &fixture),
    ]);
    let refresher2 = MockRefresher::new(vec![Ok(tokens(
        "NEWER-ACCESS",
        "NEWER-REFRESH",
        Some(3600),
        None,
    ))]);
    let (_store2, manager2) = manager_with(
        refresher2.clone(),
        session("OLD2-ACCESS", Some("OLD2-REFRESH"), Some(now + 3600)),
    );
    let api2 = OfficialApi::new(
        SoundCloudEndpoints::default(),
        transport2.clone(),
        manager2.clone(),
        RateLimiter::new(RateLimitConfig {
            capacity: 100.0,
            refill_per_sec: 100.0,
        }),
    )
    .unwrap();
    let error = api2
        .search(&kay_shell_lib::soundcloud::api::SearchRequest {
            kind: SoundCloudSearchKind::Tracks,
            query: "lofi".to_string(),
            offset: 0,
            limit: 5,
        })
        .await
        .unwrap_err();
    assert_eq!(error, SoundCloudError::AuthorizationFailed);
    assert_eq!(transport2.calls().len(), 2);
    assert_eq!(refresher2.calls(), 1);
}


#[tokio::test]
async fn invalid_grant_clears_session_marks_reauth_and_blocks_further_refresh() {
    let now = now_unix();
    let refresher = MockRefresher::new(vec![Err(SoundCloudError::InvalidGrant)]);
    let (_store, manager) = manager_with(
        refresher.clone(),
        session("OLD-ACCESS", Some("OLD-REFRESH"), Some(now + 10)),
    );
    let error = manager.current_access_token().await.unwrap_err();
    assert_eq!(error, SoundCloudError::SessionExpired);
    assert_eq!(refresher.calls(), 1);
    assert_eq!(manager.load_session().unwrap(), None);
    assert!(manager.reauth_required());
    let status = manager.session_status().unwrap();
    assert!(!status.present);
    assert!(!status.valid);
    assert!(status.reauth_required);

    // Further calls do not hit the token endpoint again.
    let again = manager.current_access_token().await.unwrap_err();
    assert_eq!(again, SoundCloudError::SessionExpired);
    assert_eq!(refresher.calls(), 1);

    // Provider status reflects reauthorization requirement and official backend.
    let provider = SoundCloudProvider::from_session(manager.clone()).unwrap();
    let provider_status = provider.status();
    assert!(provider_status.official_configured);
    assert!(!provider_status.connected);
    assert!(provider_status.reauth_required);
    assert_eq!(
        provider_status.blocking_reason.as_deref(),
        Some("oauth_reauth_required")
    );

    // A new authorization session clears reauth_required.
    let fresh = session("FRESH-ACCESS", Some("FRESH-REFRESH"), Some(now + 3600));
    manager.save_session(&fresh).unwrap();
    assert!(!manager.reauth_required());
    assert!(provider.status().connected);
    assert_eq!(manager.current_access_token().await.unwrap(), "FRESH-ACCESS");
}

#[tokio::test]
async fn transient_errors_preserve_session_and_allow_retry() {
    let now = now_unix();
    let refresher = MockRefresher::new(vec![
        Err(SoundCloudError::Transport),
        Err(SoundCloudError::RateLimited {
            retry_after_sec: Some(45),
        }),
        Err(SoundCloudError::HttpStatus { status: 503 }),
        Err(SoundCloudError::InvalidClient),
        Ok(tokens("RECOVERED-ACCESS", "RECOVERED-REFRESH", Some(3600), None)),
    ]);
    let (_store, manager) = manager_with(
        refresher.clone(),
        session("OLD-ACCESS", Some("OLD-REFRESH"), Some(now + 10)),
    );

    assert_eq!(
        manager.current_access_token().await.unwrap_err(),
        SoundCloudError::Transport
    );
    assert_eq!(
        manager.current_access_token().await.unwrap_err(),
        SoundCloudError::RateLimited {
            retry_after_sec: Some(45)
        }
    );
    assert_eq!(
        manager.current_access_token().await.unwrap_err(),
        SoundCloudError::HttpStatus { status: 503 }
    );
    assert_eq!(
        manager.current_access_token().await.unwrap_err(),
        SoundCloudError::InvalidClient
    );
    // Session survived every temporary/credential failure; old refresh token kept.
    let kept = manager.load_session().unwrap().unwrap();
    assert_eq!(kept.access_token, "OLD-ACCESS");
    assert_eq!(kept.refresh_token.as_deref(), Some("OLD-REFRESH"));
    assert!(!manager.reauth_required());
    assert!(manager.has_session().unwrap());

    assert_eq!(
        manager.current_access_token().await.unwrap(),
        "RECOVERED-ACCESS"
    );
    assert_eq!(refresher.calls(), 5);
    let stored = manager.load_session().unwrap().unwrap();
    assert_eq!(stored.refresh_token.as_deref(), Some("RECOVERED-REFRESH"));
}

#[tokio::test]
async fn missing_refresh_token_on_expired_session_returns_error_without_refresh() {
    let now = now_unix();
    let refresher = MockRefresher::new(vec![Ok(tokens(
        "UNUSED",
        "UNUSED-REFRESH",
        Some(3600),
        None,
    ))]);
    let (_store, manager) = manager_with(
        refresher.clone(),
        session("OLD-ACCESS", None, Some(now - 5)),
    );
    assert_eq!(
        manager.current_access_token().await.unwrap_err(),
        SoundCloudError::MissingRefreshToken
    );
    assert_eq!(refresher.calls(), 0);
    assert!(manager.load_session().unwrap().is_some());
    assert!(!manager.reauth_required());
}

#[tokio::test]
async fn session_save_failure_does_not_report_success_and_keeps_old_session() {
    let now = now_unix();
    let refresher = MockRefresher::new(vec![Ok(tokens(
        "ROTATED-ACCESS",
        "ROTATED-REFRESH",
        Some(3600),
        None,
    ))]);
    let (store, manager) = manager_with(
        refresher.clone(),
        session("OLD-ACCESS", Some("OLD-REFRESH"), Some(now + 10)),
    );
    store.set_failure(Some(MemoryStoreFailure::Write));
    let error = manager.current_access_token().await.unwrap_err();
    assert_eq!(error, SoundCloudError::KeyringWriteFailed);
    store.set_failure(None);
    let kept = manager.load_session().unwrap().unwrap();
    assert_eq!(kept.access_token, "OLD-ACCESS");
    assert_eq!(kept.refresh_token.as_deref(), Some("OLD-REFRESH"));
    assert!(!manager.reauth_required());
}

#[tokio::test]
async fn keyring_lookup_failure_during_refresh_is_propagated() {
    let now = now_unix();
    let refresher = MockRefresher::new(vec![Ok(tokens(
        "ROTATED",
        "ROTATED-REFRESH",
        Some(3600),
        None,
    ))]);
    let (store, manager) = manager_with(
        refresher.clone(),
        session("OLD-ACCESS", Some("OLD-REFRESH"), Some(now + 10)),
    );
    store.set_failure(Some(MemoryStoreFailure::Lookup));
    assert_eq!(
        manager.current_access_token().await.unwrap_err(),
        SoundCloudError::KeyringLookupFailed
    );
    assert_eq!(refresher.calls(), 0);
    store.set_failure(None);
    let kept = manager.load_session().unwrap().unwrap();
    assert_eq!(kept.access_token, "OLD-ACCESS");
}

#[tokio::test]
async fn disconnect_during_refresh_prevents_stale_session_overwrite() {
    let now = now_unix();
    let refresher = MockRefresher::delayed(
        vec![Ok(tokens(
            "STALE-ACCESS",
            "STALE-REFRESH",
            Some(3600),
            None,
        ))],
        Duration::from_millis(120),
    );
    let (_store, manager) = manager_with(
        refresher.clone(),
        session("OLD-ACCESS", Some("OLD-REFRESH"), Some(now + 10)),
    );
    let waiter = {
        let manager = manager.clone();
        tokio::spawn(async move { manager.current_access_token().await })
    };
    tokio::time::sleep(Duration::from_millis(20)).await;
    manager.clear_session().unwrap();
    let result = waiter.await.unwrap();
    assert_eq!(result, Err(SoundCloudError::NotConnected));
    assert_eq!(refresher.calls(), 1);
    assert_eq!(manager.load_session().unwrap(), None);
    assert!(!manager.has_session().unwrap());
}

#[tokio::test]
async fn concurrent_refresh_and_reauth_after_success_do_not_reuse_old_refresh() {
    let now = now_unix();
    let refresher = MockRefresher::delayed(
        vec![
            Ok(tokens("FIRST-ACCESS", "FIRST-REFRESH", Some(3600), None)),
            Ok(tokens("SECOND-ACCESS", "SECOND-REFRESH", Some(3600), None)),
        ],
        Duration::from_millis(50),
    );
    let (_store, manager) = manager_with(
        refresher.clone(),
        session("OLD-ACCESS", Some("OLD-REFRESH"), Some(now + 10)),
    );
    let mut handles = Vec::new();
    for _ in 0..3 {
        let manager = manager.clone();
        handles.push(tokio::spawn(async move {
            manager.current_access_token().await
        }));
    }
    for handle in handles {
        assert_eq!(handle.await.unwrap().unwrap(), "FIRST-ACCESS");
    }
    assert_eq!(refresher.calls(), 1);
    let inputs = refresher.inputs.lock().unwrap().clone();
    assert_eq!(inputs.len(), 1);
    assert_eq!(inputs[0].2, "OLD-REFRESH");

    // Force a later rotation by using the refreshed token as failed.
    let next = manager
        .force_refresh_access_token("FIRST-ACCESS")
        .await
        .unwrap();
    assert_eq!(next, "SECOND-ACCESS");
    assert_eq!(refresher.calls(), 2);
    let inputs = refresher.inputs.lock().unwrap().clone();
    assert_eq!(inputs[1].2, "FIRST-REFRESH");
    let stored = manager.load_session().unwrap().unwrap();
    assert_eq!(stored.refresh_token.as_deref(), Some("SECOND-REFRESH"));
}

#[tokio::test]
async fn expired_session_without_refresher_returns_session_expired() {
    let now = now_unix();
    let store = Arc::new(MemorySoundCloudStore::new());
    let manager = SoundCloudSessionManager::new(store);
    manager
        .save_session(&session(
            "OLD-ACCESS",
            Some("OLD-REFRESH"),
            Some(now - 1),
        ))
        .unwrap();
    assert_eq!(
        manager.current_access_token().await.unwrap_err(),
        SoundCloudError::SessionExpired
    );
    // Team/static provider boundary still reports safe auth error after 401.
    assert_eq!(
        manager.force_refresh_access_token("OLD-ACCESS").await.unwrap_err(),
        SoundCloudError::SessionExpired
    );
    assert!(manager.load_session().unwrap().is_some());
}


#[tokio::test]
async fn oauth_refresh_http_errors_are_mapped_safely() {
    let transport = MockTransport::new(vec![
        ok(400, "{\"error\":\"invalid_grant\"}"),
        ok(400, "{\"error\":\"invalid_client\"}"),
        ok(400, "{\"error\":\"invalid_scope\"}"),
        Ok(HttpResponse {
            status: 429,
            retry_after_sec: Some(30),
            body: "{}".to_string(),
        }),
        ok(503, "service unavailable"),
    ]);
    let client = oauth_client(transport.clone());
    let creds = credentials();

    assert_eq!(
        client.refresh_tokens(&creds, "OLD-REFRESH").await.unwrap_err(),
        SoundCloudError::InvalidGrant
    );
    assert_eq!(
        client.refresh_tokens(&creds, "OLD-REFRESH").await.unwrap_err(),
        SoundCloudError::InvalidClient
    );
    assert_eq!(
        client.refresh_tokens(&creds, "OLD-REFRESH").await.unwrap_err(),
        SoundCloudError::InvalidScope
    );
    assert_eq!(
        client.refresh_tokens(&creds, "OLD-REFRESH").await.unwrap_err(),
        SoundCloudError::RateLimited {
            retry_after_sec: Some(30)
        }
    );
    assert_eq!(
        client.refresh_tokens(&creds, "OLD-REFRESH").await.unwrap_err(),
        SoundCloudError::HttpStatus { status: 503 }
    );
    let calls = transport.calls();
    assert_eq!(calls.len(), 5);
    for call in &calls {
        assert_eq!(call.method, "POST_FORM");
        assert_eq!(call.url, "https://secure.soundcloud.com/oauth/token");
        assert!(call.body.as_deref().unwrap().contains("grant_type=refresh_token"));
    }
}

#[tokio::test]
async fn manager_maps_http_invalid_grant_to_reauth_and_http_transport_error_preserves_session() {
    let now = now_unix();
    let transport = MockTransport::new(vec![
        Err(SoundCloudError::Transport),
        ok(400, "{\"error\":\"invalid_grant\"}"),
    ]);
    let oauth = Arc::new(oauth_client(transport.clone()));
    let store = Arc::new(MemorySoundCloudStore::new());
    let manager = SoundCloudSessionManager::with_refresher(store, oauth);
    manager.save_app_credentials(&credentials()).unwrap();
    manager
        .save_session(&session(
            "OLD-ACCESS",
            Some("OLD-REFRESH"),
            Some(now + 10),
        ))
        .unwrap();

    // Temporary network failure keeps the session and refresh token.
    assert_eq!(
        manager.current_access_token().await.unwrap_err(),
        SoundCloudError::Transport
    );
    assert!(manager.has_session().unwrap());
    assert!(!manager.reauth_required());

    // invalid_grant from the real token-endpoint error mapper marks reauth.
    assert_eq!(
        manager.current_access_token().await.unwrap_err(),
        SoundCloudError::SessionExpired
    );
    assert!(manager.reauth_required());
    assert_eq!(manager.load_session().unwrap(), None);
    assert_eq!(transport.calls().len(), 2);
}


#[tokio::test]
async fn session_and_rotated_tokens_persist_across_restart() {
    let now = now_unix();
    let store = Arc::new(MemorySoundCloudStore::new());
    let refresher1 = MockRefresher::new(vec![Ok(tokens(
        "FIRST-ACCESS",
        "FIRST-REFRESH",
        Some(3600),
        None,
    ))]);
    {
        let manager =
            SoundCloudSessionManager::with_refresher(store.clone(), refresher1.clone());
        manager.save_app_credentials(&credentials()).unwrap();
        manager
            .save_session(&session(
                "INITIAL-ACCESS",
                Some("INITIAL-REFRESH"),
                Some(now + 3600),
            ))
            .unwrap();
        assert_eq!(
            manager
                .force_refresh_access_token("INITIAL-ACCESS")
                .await
                .unwrap(),
            "FIRST-ACCESS"
        );
    }
    assert_eq!(refresher1.calls(), 1);

    // New manager instance simulates an app restart using the same store.
    let refresher2 = MockRefresher::new(vec![Ok(tokens(
        "SECOND-ACCESS",
        "SECOND-REFRESH",
        Some(3600),
        None,
    ))]);
    let restarted = SoundCloudSessionManager::with_refresher(store, refresher2.clone());
    let loaded = restarted.load_session().unwrap().unwrap();
    assert_eq!(loaded.access_token, "FIRST-ACCESS");
    assert_eq!(loaded.refresh_token.as_deref(), Some("FIRST-REFRESH"));
    assert_eq!(loaded.account_id.as_deref(), Some("user-123"));
    let status = restarted.session_status().unwrap();
    assert!(status.present);
    assert!(status.valid);
    assert_eq!(restarted.current_access_token().await.unwrap(), "FIRST-ACCESS");
    assert_eq!(refresher2.calls(), 0);
    assert_eq!(
        restarted
            .force_refresh_access_token("FIRST-ACCESS")
            .await
            .unwrap(),
        "SECOND-ACCESS"
    );
    assert_eq!(refresher2.calls(), 1);
    assert_eq!(
        restarted.load_session().unwrap().unwrap().refresh_token.as_deref(),
        Some("SECOND-REFRESH")
    );
}

#[tokio::test]
async fn disconnect_waits_for_inflight_refresh_and_clears_without_stale_overwrite() {
    let now = now_unix();
    let refresher = MockRefresher::delayed(
        vec![Ok(tokens(
            "ROTATED-ACCESS",
            "ROTATED-REFRESH",
            Some(3600),
            None,
        ))],
        Duration::from_millis(100),
    );
    let (_store, manager) = manager_with(
        refresher.clone(),
        session("OLD-ACCESS", Some("OLD-REFRESH"), Some(now + 10)),
    );
    let transport = MockTransport::new(vec![Ok(HttpResponse {
        status: 204,
        retry_after_sec: None,
        body: String::new(),
    })]);
    let oauth = oauth_client(transport.clone());

    let refresh_waiter = {
        let manager = manager.clone();
        tokio::spawn(async move { manager.current_access_token().await })
    };
    tokio::time::sleep(Duration::from_millis(20)).await;
    disconnect_and_clear(&oauth, &manager).await.unwrap();
    assert_eq!(
        refresh_waiter.await.unwrap().unwrap(),
        "ROTATED-ACCESS"
    );
    assert_eq!(refresher.calls(), 1);
    assert_eq!(manager.load_session().unwrap(), None);
    assert!(!manager.reauth_required());

    let calls = transport.calls();
    assert_eq!(calls.len(), 1);
    assert_eq!(calls[0].method, "POST_EMPTY");
    assert_eq!(calls[0].url, "https://api.soundcloud.com/disconnect");
    assert!(calls[0]
        .headers
        .contains(&("Authorization".to_string(), "OAuth ROTATED-ACCESS".to_string())));
}
