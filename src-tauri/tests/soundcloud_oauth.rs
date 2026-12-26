//! SC-02B mocked OAuth tests: PKCE, callback validation, loopback server,
//! token exchange, session persistence and disconnect.
//!
//! No real SoundCloud requests, credentials, browser or Secret Service entries
//! are used. The local HTTP server binds only to 127.0.0.1 with an ephemeral
//! port for the callback tests.

use std::collections::VecDeque;
use std::io::{Read, Write};
use std::net::TcpStream;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use async_trait::async_trait;
use reqwest::Url;
use serde_json::json;

use kay_shell_lib::soundcloud::error::SoundCloudError;
use kay_shell_lib::soundcloud::http::{
    HttpResponse, RateLimitConfig, RateLimiter, SoundCloudTransport,
};
use kay_shell_lib::soundcloud::oauth::{
    DEFAULT_OAUTH_TIMEOUT, DisconnectOutcome, LoopbackCallbackServer, OAuthCallbackOutcome,
    OAuthFlow, OAuthPkce, SOUNDCLOUD_DISCONNECT_URL, SOUNDCLOUD_ME_URL, SOUNDCLOUD_TOKEN_URL,
    SoundCloudOAuthClient, complete_authorization, compute_code_challenge, disconnect_and_clear,
    parse_callback_params,
};
use kay_shell_lib::soundcloud::session::{
    MemorySoundCloudStore, MemoryStoreFailure, SoundCloudAppCredentials, SoundCloudSession,
    SoundCloudSessionManager,
};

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

    fn push(&self, response: Result<HttpResponse, SoundCloudError>) {
        self.responses.lock().unwrap().push_back(response);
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

fn token_json() -> String {
    json!({
        "access_token": "TEST-ACCESS-TOKEN",
        "refresh_token": "TEST-REFRESH-TOKEN",
        "expires_in": 3600,
        "token_type": "Bearer",
        "scope": ""
    })
    .to_string()
}

fn credentials() -> SoundCloudAppCredentials {
    SoundCloudAppCredentials::new(
        "TEST-CLIENT-ID",
        "TEST-CLIENT-SECRET",
        Some("http://127.0.0.1:8765/callback".to_string()),
    )
    .unwrap()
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

fn grant_for(flow: &OAuthFlow, code: &str) -> kay_shell_lib::soundcloud::oauth::OAuthGrant {
    let params = parse_callback_params(&format!("code={code}&state={}", flow.pkce().state()), None)
        .unwrap();
    flow.consume_callback(&params).unwrap()
}

fn send_http(redirect_uri: &str, target: &str, method: &str, body: Option<&str>) -> String {
    let url = Url::parse(redirect_uri).unwrap();
    let port = url.port().expect("ephemeral port");
    let mut stream = TcpStream::connect(("127.0.0.1", port)).unwrap();
    let request = if let Some(body) = body {
        format!(
            "{method} {target} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nContent-Type: application/x-www-form-urlencoded\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        )
    } else {
        format!("{method} {target} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n")
    };
    stream.write_all(request.as_bytes()).unwrap();
    let mut response = String::new();
    stream.read_to_string(&mut response).unwrap();
    response
}

#[test]
fn pkce_s256_matches_rfc7636_vector_and_generates_safe_values() {
    assert_eq!(
        compute_code_challenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"),
        "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
    );
    let pkce = OAuthPkce::generate().unwrap();
    assert!((43..=128).contains(&pkce.code_verifier().len()));
    assert!(pkce
        .code_verifier()
        .chars()
        .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_' | '.' | '~')));
    assert_eq!(
        pkce.code_challenge(),
        compute_code_challenge(pkce.code_verifier())
    );
    assert_eq!(pkce.state().len(), 43);
}

#[test]
fn authorize_url_has_required_params_and_no_secret_or_scope() {
    let flow = OAuthFlow::start("http://127.0.0.1:8765/callback").unwrap();
    let auth_url = flow.authorize_url("CLIENT-ID").unwrap();
    let url = Url::parse(&auth_url).unwrap();
    assert_eq!(url.origin().ascii_serialization(), "https://secure.soundcloud.com");
    assert_eq!(url.path(), "/authorize");
    let pairs: std::collections::HashMap<_, _> = url.query_pairs().into_owned().collect();
    assert_eq!(pairs.get("client_id").map(String::as_str), Some("CLIENT-ID"));
    assert_eq!(
        pairs.get("redirect_uri").map(String::as_str),
        Some("http://127.0.0.1:8765/callback")
    );
    assert_eq!(pairs.get("response_type").map(String::as_str), Some("code"));
    assert_eq!(
        pairs.get("code_challenge").map(String::as_str),
        Some(flow.pkce().code_challenge())
    );
    assert_eq!(
        pairs.get("code_challenge_method").map(String::as_str),
        Some("S256")
    );
    assert_eq!(
        pairs.get("state").map(String::as_str),
        Some(flow.pkce().state())
    );
    assert!(!auth_url.contains("client_secret"));
    assert!(!auth_url.contains("TEST-CLIENT-SECRET"));
    assert!(!pairs.contains_key("scope"));
    let debug = format!("{flow:?}");
    assert!(!debug.contains(flow.pkce().state()));
    assert!(!debug.contains(flow.pkce().code_verifier()));
}

#[test]
fn callback_validation_errors_and_code_reuse_protection() {
    let flow = OAuthFlow::start("http://127.0.0.1:8765/callback").unwrap();
    let state = flow.pkce().state().to_string();

    let wrong_state = parse_callback_params("code=abc&state=wrong", None).unwrap();
    assert_eq!(
        flow.consume_callback(&wrong_state),
        Err(SoundCloudError::OAuthStateMismatch)
    );

    let missing = parse_callback_params("state=abc", None).unwrap();
    assert_eq!(
        flow.consume_callback(&missing),
        Err(SoundCloudError::OAuthStateMismatch)
    );

    let error = parse_callback_params(
        &format!("error=access_denied&state={state}"),
        None,
    )
    .unwrap();
    assert_eq!(
        flow.consume_callback(&error),
        Err(SoundCloudError::OAuthCancelled)
    );

    // A fresh flow accepts a valid code once, then rejects reuse.
    let flow = OAuthFlow::start("http://127.0.0.1:8765/callback").unwrap();
    let state = flow.pkce().state().to_string();
    let valid = parse_callback_params(&format!("code=good-code&state={state}"), None).unwrap();
    let grant = flow.consume_callback(&valid).unwrap();
    assert!(!format!("{grant:?}").contains("good-code"));
    assert!(!format!("{grant:?}").contains(flow.pkce().code_verifier()));
    assert_eq!(
        flow.consume_callback(&valid),
        Err(SoundCloudError::OAuthCodeAlreadyUsed)
    );

    // Other OAuth error codes map to a safe callback error.
    let flow = OAuthFlow::start("http://127.0.0.1:8765/callback").unwrap();
    let state = flow.pkce().state().to_string();
    let error = parse_callback_params(&format!("error=server_error&state={state}"), None).unwrap();
    assert_eq!(
        flow.consume_callback(&error),
        Err(SoundCloudError::OAuthCallbackError)
    );

    assert!(parse_callback_params("code=a&code=b&state=s", None).is_err());
    assert_eq!(
        parse_callback_params("code=abc", None).unwrap().code.as_deref(),
        Some("abc")
    );
}

#[test]
fn loopback_server_accepts_valid_callback_and_ignores_wrong_path() {
    let server = LoopbackCallbackServer::bind("http://127.0.0.1:0/callback").unwrap();
    let redirect_uri = server.redirect_uri().to_string();
    assert!(redirect_uri.starts_with("http://127.0.0.1:"));
    assert!(redirect_uri.ends_with("/callback"));
    let state = "expected-state-value".to_string();
    let expected_state = state.clone();
    let handle = std::thread::spawn(move || {
        server.wait_for_callback(&expected_state, Duration::from_secs(3), &AtomicBool::new(false))
    });
    // Wrong path must be answered 404 and not terminate the server.
    let not_found = send_http(&redirect_uri, "/favicon.ico", "GET", None);
    assert!(not_found.starts_with("HTTP/1.1 404"));
    let response = send_http(
        &redirect_uri,
        &format!("/callback?code=valid-code&state={state}"),
        "GET",
        None,
    );
    assert!(response.starts_with("HTTP/1.1 200"));
    assert!(!response.contains("valid-code"));
    let outcome = handle.join().unwrap().unwrap();
    assert_eq!(
        outcome,
        OAuthCallbackOutcome::Code {
            code: "valid-code".to_string()
        }
    );
    assert!(!format!("{outcome:?}").contains("valid-code"));
}

#[test]
fn loopback_server_rejects_wrong_state_and_error_callback() {
    for (target, expected_error) in [
        (
            "/callback?code=abc&state=wrong-state",
            SoundCloudError::OAuthStateMismatch,
        ),
        (
            "/callback?error=access_denied&state=good-state",
            SoundCloudError::OAuthCancelled,
        ),
    ] {
        let server = LoopbackCallbackServer::bind("http://127.0.0.1:0/callback").unwrap();
        let redirect_uri = server.redirect_uri().to_string();
        let handle = std::thread::spawn(move || {
            server.wait_for_callback("good-state", Duration::from_secs(3), &AtomicBool::new(false))
        });
        let response = send_http(&redirect_uri, target, "GET", None);
        if expected_error == SoundCloudError::OAuthStateMismatch {
            assert!(response.starts_with("HTTP/1.1 400"));
            assert_eq!(handle.join().unwrap().err(), Some(expected_error));
        } else {
            // Error callbacks are returned as an outcome for the flow to map.
            assert!(response.starts_with("HTTP/1.1 200"));
            let outcome = handle.join().unwrap().unwrap();
            assert_eq!(
                outcome,
                OAuthCallbackOutcome::Error {
                    error: "access_denied".to_string()
                }
            );
        }
    }

    // Flow maps an access_denied outcome to OAuthCancelled.
    let flow = OAuthFlow::start("http://127.0.0.1:8765/callback").unwrap();
    assert_eq!(
        flow.consume_outcome(OAuthCallbackOutcome::Error {
            error: "access_denied".to_string()
        }),
        Err(SoundCloudError::OAuthCancelled)
    );
}

#[test]
fn loopback_server_handles_post_form_callback() {
    let server = LoopbackCallbackServer::bind("http://127.0.0.1:0/callback").unwrap();
    let redirect_uri = server.redirect_uri().to_string();
    let handle = std::thread::spawn(move || {
        server.wait_for_callback("post-state", Duration::from_secs(3), &AtomicBool::new(false))
    });
    let response = send_http(
        &redirect_uri,
        "/callback",
        "POST",
        Some("code=post-code&state=post-state"),
    );
    assert!(response.starts_with("HTTP/1.1 200"));
    assert_eq!(
        handle.join().unwrap().unwrap(),
        OAuthCallbackOutcome::Code {
            code: "post-code".to_string()
        }
    );
}

#[test]
fn loopback_server_times_out_and_cancels() {
    let server = LoopbackCallbackServer::bind("http://127.0.0.1:0/callback").unwrap();
    assert_eq!(
        server
            .wait_for_callback("state", Duration::from_millis(80), &AtomicBool::new(false))
            .err(),
        Some(SoundCloudError::OAuthTimeout)
    );

    let cancel = AtomicBool::new(false);
    cancel.store(true, Ordering::SeqCst);
    assert_eq!(
        server
            .wait_for_callback("state", DEFAULT_OAUTH_TIMEOUT, &cancel)
            .err(),
        Some(SoundCloudError::OAuthCancelled)
    );

    // Cancellation while waiting wakes within a few poll intervals.
    let cancel = Arc::new(AtomicBool::new(false));
    let cancel_thread = Arc::clone(&cancel);
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(60));
        cancel_thread.store(true, Ordering::SeqCst);
    });
    let server = LoopbackCallbackServer::bind("http://127.0.0.1:0/callback").unwrap();
    assert_eq!(
        server
            .wait_for_callback("state", Duration::from_secs(2), &cancel)
            .err(),
        Some(SoundCloudError::OAuthCancelled)
    );
}

#[test]
fn loopback_server_rejects_non_loopback_redirect_uris() {
    for bad in [
        "http://localhost:8765/callback",
        "http://127.0.0.2:8765/callback",
        "https://127.0.0.1:8765/callback",
        "http://127.0.0.1/callback",
        "http://127.0.0.1:8765/callback?x=1",
        "http://user@127.0.0.1:8765/callback",
        "not-a-url",
    ] {
        assert!(
            LoopbackCallbackServer::bind(bad).is_err(),
            "expected reject: {bad}"
        );
    }
}

#[tokio::test]
async fn token_exchange_saves_session_and_account_info() {
    let transport = MockTransport::new(vec![
        ok(200, &token_json()),
        ok(200, &json!({"id": 12345, "username": "kay-user"}).to_string()),
    ]);
    let client = oauth_client(transport.clone());
    let manager = SoundCloudSessionManager::new(Arc::new(MemorySoundCloudStore::new()));
    let flow = OAuthFlow::start("http://127.0.0.1:8765/callback").unwrap();
    let grant = grant_for(&flow, "one-time-code");
    let creds = credentials();
    let session = complete_authorization(&client, &manager, &creds, grant, 1_000)
        .await
        .unwrap();
    assert_eq!(session.access_token, "TEST-ACCESS-TOKEN");
    assert_eq!(session.refresh_token.as_deref(), Some("TEST-REFRESH-TOKEN"));
    assert_eq!(session.expires_at, Some(4_600));
    assert_eq!(session.token_type.as_deref(), Some("Bearer"));
    assert_eq!(session.account_id.as_deref(), Some("12345"));
    assert_eq!(session.account_name.as_deref(), Some("kay-user"));
    assert_eq!(session.connected_at, 1_000);
    let stored = manager.load_session().unwrap().unwrap();
    assert_eq!(stored.access_token, "TEST-ACCESS-TOKEN");
    assert_eq!(stored.account_name.as_deref(), Some("kay-user"));
    assert!(manager.session_status_at(1_000).unwrap().valid);

    let calls = transport.calls();
    assert_eq!(calls.len(), 2);
    assert_eq!(calls[0].method, "POST_FORM");
    assert_eq!(calls[0].url, SOUNDCLOUD_TOKEN_URL);
    assert!(!calls[0].url.contains("client_secret"));
    assert!(calls[0]
        .headers
        .iter()
        .any(|(name, value)| name.eq_ignore_ascii_case("content-type")
            && value.starts_with("application/x-www-form-urlencoded")));
    let body = calls[0].body.as_deref().unwrap();
    assert!(body.contains("grant_type=authorization_code"));
    assert!(body.contains("client_id=TEST-CLIENT-ID"));
    assert!(body.contains("client_secret=TEST-CLIENT-SECRET"));
    assert!(body.contains("redirect_uri=http%3A%2F%2F127.0.0.1%3A8765%2Fcallback"));
    assert!(body.contains("code=one-time-code"));
    assert!(body.contains("code_verifier="));
    assert_eq!(calls[1].method, "GET");
    assert_eq!(calls[1].url, SOUNDCLOUD_ME_URL);
    assert!(calls[1]
        .headers
        .iter()
        .any(|(name, value)| name.eq_ignore_ascii_case("authorization")
            && value == "OAuth TEST-ACCESS-TOKEN"));
    assert!(!format!("{client:?}").contains("TEST-ACCESS-TOKEN"));
}

#[tokio::test]
async fn token_exchange_works_without_account_fetch() {
    let transport = MockTransport::new(vec![ok(200, &token_json())]);
    let client = oauth_client(transport);
    let manager = SoundCloudSessionManager::new(Arc::new(MemorySoundCloudStore::new()));
    let flow = OAuthFlow::start("http://127.0.0.1:8765/callback").unwrap();
    let grant = grant_for(&flow, "code-no-me");
    let session = complete_authorization(&client, &manager, &credentials(), grant, 500)
        .await
        .unwrap();
    assert_eq!(session.account_id, None);
    assert_eq!(session.account_name, None);
    assert!(session.refresh_token.is_some());
    assert_eq!(session.expires_at, Some(4_100));
}

#[tokio::test]
async fn token_exchange_maps_oauth_errors_and_saves_nothing() {
    let cases = [
        (
            HttpResponse {
                status: 401,
                retry_after_sec: None,
                body: r#"{"error":"invalid_client"}"#.to_string(),
            },
            SoundCloudError::InvalidClient,
        ),
        (
            HttpResponse {
                status: 400,
                retry_after_sec: None,
                body: r#"{"error":"invalid_grant"}"#.to_string(),
            },
            SoundCloudError::InvalidGrant,
        ),
        (
            HttpResponse {
                status: 400,
                retry_after_sec: None,
                body: r#"{"error":"invalid_scope"}"#.to_string(),
            },
            SoundCloudError::InvalidScope,
        ),
        (
            HttpResponse {
                status: 429,
                retry_after_sec: Some(30),
                body: String::new(),
            },
            SoundCloudError::RateLimited {
                retry_after_sec: Some(30),
            },
        ),
        (
            HttpResponse {
                status: 500,
                retry_after_sec: None,
                body: String::new(),
            },
            SoundCloudError::HttpStatus { status: 500 },
        ),
    ];
    for (response, expected) in cases {
        let transport = MockTransport::new(vec![Ok(response)]);
        let client = oauth_client(transport);
        let manager = SoundCloudSessionManager::new(Arc::new(MemorySoundCloudStore::new()));
        let flow = OAuthFlow::start("http://127.0.0.1:8765/callback").unwrap();
        let grant = grant_for(&flow, "bad-code");
        let error = complete_authorization(&client, &manager, &credentials(), grant, 100)
            .await
            .unwrap_err();
        assert_eq!(error, expected);
        assert_eq!(manager.load_session().unwrap(), None);
    }

    // Network failure also leaves no session.
    let transport = MockTransport::new(vec![Err(SoundCloudError::Transport)]);
    let client = oauth_client(transport);
    let manager = SoundCloudSessionManager::new(Arc::new(MemorySoundCloudStore::new()));
    let flow = OAuthFlow::start("http://127.0.0.1:8765/callback").unwrap();
    let grant = grant_for(&flow, "network-code");
    assert_eq!(
        complete_authorization(&client, &manager, &credentials(), grant, 100)
            .await
            .unwrap_err(),
        SoundCloudError::Transport
    );
    assert_eq!(manager.load_session().unwrap(), None);
}

#[tokio::test]
async fn duplicate_authorization_code_is_rejected_before_second_exchange() {
    let transport = MockTransport::new(vec![ok(200, &token_json())]);
    let client = oauth_client(transport.clone());
    let manager = SoundCloudSessionManager::new(Arc::new(MemorySoundCloudStore::new()));
    let flow1 = OAuthFlow::start("http://127.0.0.1:8765/callback").unwrap();
    let grant1 = grant_for(&flow1, "same-code");
    let flow2 = OAuthFlow::start("http://127.0.0.1:8765/callback").unwrap();
    let grant2 = grant_for(&flow2, "same-code");
    let creds = credentials();
    let tokens = client.exchange_code(&creds, grant1).await.unwrap();
    assert_eq!(tokens.access_token, "TEST-ACCESS-TOKEN");
    let second = complete_authorization(&client, &manager, &creds, grant2, 100).await;
    assert_eq!(second, Err(SoundCloudError::OAuthCodeAlreadyUsed));
    assert_eq!(transport.calls().len(), 1);
    assert_eq!(manager.load_session().unwrap(), None);
}

#[tokio::test]
async fn invalid_credentials_are_rejected_before_network() {
    let transport = MockTransport::new(vec![]);
    let client = oauth_client(transport.clone());
    let flow = OAuthFlow::start("http://127.0.0.1:8765/callback").unwrap();
    let grant = grant_for(&flow, "code");
    let invalid = SoundCloudAppCredentials {
        client_id: String::new(),
        client_secret: "secret".to_string(),
        redirect_uri: Some("http://127.0.0.1:8765/callback".to_string()),
    };
    assert_eq!(
        client.exchange_code(&invalid, grant).await,
        Err(SoundCloudError::InvalidCredentials)
    );
    assert!(transport.calls().is_empty());
}

#[tokio::test]
async fn save_failure_clears_partial_session() {
    let store = Arc::new(MemorySoundCloudStore::new());
    store.set_failure(Some(MemoryStoreFailure::Write));
    let manager = SoundCloudSessionManager::new(store.clone());
    let transport = MockTransport::new(vec![
        ok(200, &token_json()),
        ok(200, &json!({"id": 1, "username": "user"}).to_string()),
    ]);
    let client = oauth_client(transport);
    let flow = OAuthFlow::start("http://127.0.0.1:8765/callback").unwrap();
    let grant = grant_for(&flow, "save-fail-code");
    let error = complete_authorization(&client, &manager, &credentials(), grant, 100)
        .await
        .unwrap_err();
    assert_eq!(error, SoundCloudError::KeyringWriteFailed);
    store.set_failure(None);
    assert_eq!(manager.load_session().unwrap(), None);
}

#[tokio::test]
async fn disconnect_calls_endpoint_and_clears_only_soundcloud_session() {
    let transport = MockTransport::new(vec![Ok(HttpResponse {
        status: 204,
        retry_after_sec: None,
        body: String::new(),
    })]);
    let client = oauth_client(transport.clone());
    let manager = SoundCloudSessionManager::new(Arc::new(MemorySoundCloudStore::new()));
    manager
        .save_session(&SoundCloudSession::new(
            "DISCONNECT-ACCESS-TOKEN",
            Some("refresh".to_string()),
            Some(9_999_999),
            Some("Bearer".to_string()),
            Some("user".to_string()),
            100,
        ))
        .unwrap();
    disconnect_and_clear(&client, &manager).await.unwrap();
    assert_eq!(manager.load_session().unwrap(), None);
    let calls = transport.calls();
    assert_eq!(calls.len(), 1);
    assert_eq!(calls[0].method, "POST_EMPTY");
    assert_eq!(calls[0].url, SOUNDCLOUD_DISCONNECT_URL);
    assert!(calls[0]
        .headers
        .iter()
        .any(|(name, value)| name.eq_ignore_ascii_case("authorization")
            && value == "OAuth DISCONNECT-ACCESS-TOKEN"));
    assert_eq!(calls[0].body, None);
}

#[tokio::test]
async fn disconnect_handles_already_invalid_and_server_errors() {
    // 400/401 means the token is already invalid; clear locally.
    for status in [400_u16, 401] {
        let transport = MockTransport::new(vec![Ok(HttpResponse {
            status,
            retry_after_sec: None,
            body: String::new(),
        })]);
        let client = oauth_client(transport);
        let manager = SoundCloudSessionManager::new(Arc::new(MemorySoundCloudStore::new()));
        manager
            .save_session(&SoundCloudSession::new(
                "token",
                Some("refresh".to_string()),
                Some(9_999_999),
                None,
                None,
                100,
            ))
            .unwrap();
        disconnect_and_clear(&client, &manager).await.unwrap();
        assert_eq!(manager.load_session().unwrap(), None);
    }

    // 5xx keeps the local session so the user can retry.
    let transport = MockTransport::new(vec![Ok(HttpResponse {
        status: 500,
        retry_after_sec: None,
        body: String::new(),
    })]);
    let client = oauth_client(transport);
    let manager = SoundCloudSessionManager::new(Arc::new(MemorySoundCloudStore::new()));
    manager
        .save_session(&SoundCloudSession::new(
            "token",
            Some("refresh".to_string()),
            Some(9_999_999),
            None,
            None,
            100,
        ))
        .unwrap();
    assert_eq!(
        disconnect_and_clear(&client, &manager).await,
        Err(SoundCloudError::HttpStatus { status: 500 })
    );
    assert!(manager.load_session().unwrap().is_some());

    // No local session is an idempotent success with no network call.
    let transport = MockTransport::new(vec![]);
    let client = oauth_client(transport.clone());
    let manager = SoundCloudSessionManager::new(Arc::new(MemorySoundCloudStore::new()));
    disconnect_and_clear(&client, &manager).await.unwrap();
    assert!(transport.calls().is_empty());
}

#[test]
fn disconnect_outcome_is_debug_safe() {
    assert_eq!(format!("{:?}", DisconnectOutcome::Revoked), "Revoked");
}
