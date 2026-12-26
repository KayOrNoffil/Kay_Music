//! VK session (Secret Service) + short-lived `web_token` management.
//!
//! Reads the same Secret Service entries populated by the VK-WEB-02 Connect
//! Flow (`service=kay-music provider=vk item=p|remixsid`). Secret values are
//! kept in memory only and never included in Debug/Display/log output.
//!
//! HTTP is fully asynchronous (`reqwest::Client`): no blocking client, no
//! nested Tokio runtime, no `block_on`.

use std::fmt;
use std::io::Write;
use std::process::{Command, Stdio};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use async_trait::async_trait;
use reqwest::Client;
use reqwest::header::{CONTENT_TYPE, COOKIE, ORIGIN, REFERER, USER_AGENT};
use serde_json::Value;

use crate::vk::error::VkError;
use crate::vk::{VK_CLIENT_ID, VK_USER_AGENT, VK_WEB_TOKEN_URL};

const KEYRING_SERVICE_VALUE: &str = "kay-music";
const KEYRING_PROVIDER_VALUE: &str = "vk";
const KEYRING_ITEM_P: &str = "p";
const KEYRING_ITEM_REMIXSID: &str = "remixsid";
const KEYRING_LABEL: &str = "KAY Music VK web session";

/// Refresh the web token this many seconds before `expires`.
const REFRESH_THRESHOLD_SECS: i64 = 60;

#[derive(Clone, PartialEq, Eq)]
pub struct SessionCookies {
    pub(crate) p: String,
    pub(crate) remixsid: String,
}

impl SessionCookies {
    #[cfg(test)]
    pub(crate) fn new(p: impl Into<String>, remixsid: impl Into<String>) -> Self {
        Self {
            p: p.into(),
            remixsid: remixsid.into(),
        }
    }

    fn cookie_header(&self) -> String {
        format!("p={}; remixsid={}", self.p, self.remixsid)
    }
}

impl fmt::Debug for SessionCookies {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("SessionCookies")
            .field("p", &"[redacted]")
            .field("remixsid", &"[redacted]")
            .finish()
    }
}

struct WebToken {
    access_token: String,
    expires: i64,
    user_id: i64,
}

impl fmt::Debug for WebToken {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("WebToken")
            .field("access_token", &"[redacted]")
            .field("expires", &self.expires)
            .field("user_id_present", &(self.user_id > 0))
            .finish()
    }
}

#[derive(Clone)]
struct CachedToken {
    access_token: String,
    expires: i64,
    user_id: i64,
}

fn now_unix() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_secs() as i64)
        .unwrap_or(0)
}

/// Namespace for Secret Service entries. Production uses the VK-WEB-02
/// namespace (`kay-music` / `vk`); tests use unique temporary namespaces with
/// the same `secret-tool` backend so real user cookies are never touched.
#[derive(Clone)]
pub(crate) struct SessionKeyring {
    service: String,
    provider: String,
}

impl SessionKeyring {
    pub(crate) fn new(service: impl Into<String>, provider: impl Into<String>) -> Self {
        Self {
            service: service.into(),
            provider: provider.into(),
        }
    }

    pub(crate) fn production() -> Self {
        Self::new(KEYRING_SERVICE_VALUE, KEYRING_PROVIDER_VALUE)
    }

    fn attrs(&self, item: &str) -> Vec<String> {
        vec![
            "service".to_string(),
            self.service.clone(),
            "provider".to_string(),
            self.provider.clone(),
            "item".to_string(),
            item.to_string(),
        ]
    }

    pub(crate) fn lookup(&self, item: &str) -> Result<Option<String>, VkError> {
        let output = Command::new("secret-tool")
            .arg("lookup")
            .args(self.attrs(item))
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .output()
            .map_err(|_| VkError::KeyringUnavailable)?;
        if output.status.success() {
            let value = String::from_utf8_lossy(&output.stdout).trim().to_string();
            if value.is_empty() {
                Ok(None)
            } else {
                Ok(Some(value))
            }
        } else if output.status.code() == Some(1) {
            Ok(None)
        } else {
            Err(VkError::KeyringLookupFailed)
        }
    }

    pub(crate) fn store(&self, item: &str, value: &str) -> Result<(), VkError> {
        let mut child = Command::new("secret-tool")
            .arg("store")
            .arg(format!("--label={KEYRING_LABEL}"))
            .args(self.attrs(item))
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|_| VkError::KeyringUnavailable)?;
        if let Some(mut stdin) = child.stdin.take() {
            stdin
                .write_all(value.as_bytes())
                .map_err(|_| VkError::KeyringWriteFailed)?;
        }
        let status = child.wait().map_err(|_| VkError::KeyringWriteFailed)?;
        if !status.success() {
            return Err(VkError::KeyringWriteFailed);
        }
        Ok(())
    }

    pub(crate) fn clear(&self, item: &str) -> Result<(), VkError> {
        let status = Command::new("secret-tool")
            .arg("clear")
            .args(self.attrs(item))
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map_err(|_| VkError::KeyringUnavailable)?;
        if status.success() || status.code() == Some(1) {
            Ok(())
        } else {
            Err(VkError::KeyringClearFailed)
        }
    }

    pub(crate) fn load_cookies(&self) -> Result<Option<SessionCookies>, VkError> {
        let Some(p) = self.lookup(KEYRING_ITEM_P)? else {
            return Ok(None);
        };
        let Some(remixsid) = self.lookup(KEYRING_ITEM_REMIXSID)? else {
            return Ok(None);
        };
        Ok(Some(SessionCookies { p, remixsid }))
    }

    pub(crate) fn store_cookies(&self, cookies: &SessionCookies) -> Result<(), VkError> {
        self.store(KEYRING_ITEM_P, &cookies.p)?;
        self.store(KEYRING_ITEM_REMIXSID, &cookies.remixsid)?;
        Ok(())
    }

    pub(crate) fn clear_cookies(&self) -> Result<(), VkError> {
        self.clear(KEYRING_ITEM_P)?;
        self.clear(KEYRING_ITEM_REMIXSID)?;
        Ok(())
    }

    pub(crate) fn has_session(&self) -> Result<bool, VkError> {
        let p = self.lookup(KEYRING_ITEM_P)?.is_some();
        let remixsid = self.lookup(KEYRING_ITEM_REMIXSID)?.is_some();
        Ok(p && remixsid)
    }
}

pub(crate) fn store_session_cookies(cookies: &SessionCookies) -> Result<(), VkError> {
    SessionKeyring::production().store_cookies(cookies)
}

pub(crate) fn clear_session_cookies() -> Result<(), VkError> {
    SessionKeyring::production().clear_cookies()
}

pub(crate) fn keyring_has_session() -> Result<bool, VkError> {
    SessionKeyring::production().has_session()
}

pub(crate) fn cookie_present(item: &str) -> Result<bool, VkError> {
    Ok(SessionKeyring::production().lookup(item)?.is_some())
}

/// Loads the VK Web Session cookies from the Linux Secret Service using the
/// same entries as the VK-WEB-02 Connect Flow. Returns `None` when the user
/// has not connected VK (or after an explicit disconnect).
pub fn load_session_cookies() -> Result<Option<SessionCookies>, VkError> {
    SessionKeyring::production().load_cookies()
}

/// Returns true when both VK-WEB-02 Secret Service entries are present.
/// Only presence is checked; values are never returned or logged.
pub fn session_present() -> Result<bool, VkError> {
    SessionKeyring::production().has_session()
}

fn parse_web_token_response(status: u16, body: &str) -> Result<WebToken, VkError> {
    if status != 200 {
        return Err(VkError::HttpStatus { status });
    }
    let value: Value = serde_json::from_str(body).map_err(|_| VkError::WebTokenRejected)?;
    let kind = value.get("type").and_then(Value::as_str).unwrap_or("");
    if kind != "okay" {
        let info = value
            .get("error_info")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_ascii_lowercase();
        let code = value
            .get("error_code")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_ascii_lowercase();
        if info.contains("unauthor")
            || info.contains("expired")
            || code.contains("unauthor")
            || code.contains("expired")
        {
            return Err(VkError::SessionExpired);
        }
        return Err(VkError::WebTokenRejected);
    }
    let data = value
        .get("data")
        .and_then(Value::as_object)
        .ok_or(VkError::UnexpectedResponse)?;
    let access_token = data
        .get("access_token")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|token| !token.is_empty())
        .ok_or(VkError::UnexpectedResponse)?
        .to_string();
    let expires = data
        .get("expires")
        .and_then(Value::as_i64)
        .ok_or(VkError::UnexpectedResponse)?;
    let user_id = data.get("user_id").and_then(Value::as_i64).unwrap_or(0);
    Ok(WebToken {
        access_token,
        expires,
        user_id,
    })
}

/// Abstraction used by the provider so tests can supply tokens without
/// touching Secret Service or the network.
#[async_trait]
pub trait VkSessionProvider: Send + Sync {
    /// Returns a valid access token. `force_refresh = true` bypasses the
    /// in-memory cache and calls `web_token` again using stored cookies.
    async fn token(&self, force_refresh: bool) -> Result<String, VkError>;

    /// Current VK user id associated with the web token, when available.
    async fn user_id(&self) -> Result<Option<i64>, VkError> {
        Ok(None)
    }
}

pub struct VkSessionManager {
    client: Client,
    cache: Mutex<Option<CachedToken>>,
    refresh_threshold_secs: i64,
    web_token_url: String,
    keyring: SessionKeyring,
}

impl VkSessionManager {
    pub fn new(client: Client) -> Self {
        Self {
            client,
            cache: Mutex::new(None),
            refresh_threshold_secs: REFRESH_THRESHOLD_SECS,
            web_token_url: VK_WEB_TOKEN_URL.to_string(),
            keyring: SessionKeyring::production(),
        }
    }

    #[cfg(test)]
    pub(crate) fn with_test_config(
        client: Client,
        web_token_url: String,
        keyring: SessionKeyring,
        refresh_threshold_secs: i64,
    ) -> Self {
        Self {
            client,
            cache: Mutex::new(None),
            refresh_threshold_secs,
            web_token_url,
            keyring,
        }
    }

    async fn exchange_web_token(&self, cookies: &SessionCookies) -> Result<WebToken, VkError> {
        let response = self
            .client
            .post(&self.web_token_url)
            .header(USER_AGENT, VK_USER_AGENT)
            .header(CONTENT_TYPE, "application/x-www-form-urlencoded")
            .header(ORIGIN, "https://vk.ru")
            .header(REFERER, "https://vk.ru/")
            .header(COOKIE, cookies.cookie_header())
            .body(format!("version=1&app_id={VK_CLIENT_ID}"))
            .send()
            .await
            .map_err(|_| VkError::WebTokenRequestFailed)?;
        let status = response.status().as_u16();
        let body = response
            .text()
            .await
            .map_err(|_| VkError::WebTokenRequestFailed)?;
        parse_web_token_response(status, &body)
    }
}

#[async_trait]
impl VkSessionProvider for VkSessionManager {
    async fn token(&self, force_refresh: bool) -> Result<String, VkError> {
        if !force_refresh {
            let cache = self.cache.lock().map_err(|_| VkError::Internal)?;
            if let Some(cached) = cache.as_ref() {
                if cached.expires - now_unix() > self.refresh_threshold_secs {
                    return Ok(cached.access_token.clone());
                }
            }
        }
        // Never delete stored cookies on a network/auth failure: only an
        // explicit disconnect clears Secret Service.
        let Some(cookies) = self.keyring.load_cookies()? else {
            return Err(VkError::NotConnected);
        };
        let token = self.exchange_web_token(&cookies).await?;
        let mut cache = self.cache.lock().map_err(|_| VkError::Internal)?;
        *cache = Some(CachedToken {
            access_token: token.access_token.clone(),
            expires: token.expires,
            user_id: token.user_id,
        });
        Ok(token.access_token)
    }

    async fn user_id(&self) -> Result<Option<i64>, VkError> {
        let _ = self.token(false).await?;
        let cache = self.cache.lock().map_err(|_| VkError::Internal)?;
        Ok(cache
            .as_ref()
            .and_then(|cached| (cached.user_id > 0).then_some(cached.user_id)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::VecDeque;
    use std::io::Read;
    use std::net::TcpListener;
    use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
    use std::sync::{Arc, Mutex};
    use std::thread::{self, JoinHandle};
    use std::time::Duration;

    static KEYRING_COUNTER: AtomicU64 = AtomicU64::new(0);

    fn test_keyring() -> TempKeyring {
        let id = KEYRING_COUNTER.fetch_add(1, Ordering::SeqCst);
        TempKeyring {
            keyring: SessionKeyring::new(
                format!("kay-music-test-{}-{id}", std::process::id()),
                format!("vk-test-{id}"),
            ),
        }
    }

    struct TempKeyring {
        keyring: SessionKeyring,
    }

    impl TempKeyring {
        fn new_handle(&self) -> SessionKeyring {
            SessionKeyring::new(self.keyring.service.clone(), self.keyring.provider.clone())
        }
    }

    impl Drop for TempKeyring {
        fn drop(&mut self) {
            let _ = self.keyring.clear_cookies();
        }
    }

    #[test]
    fn session_cookies_debug_is_redacted() {
        let cookies = SessionCookies::new("p-secret-value", "remixsid-secret-value");
        let debug = format!("{:?}", cookies);
        assert!(debug.contains("[redacted]"));
        assert!(!debug.contains("p-secret-value"));
        assert!(!debug.contains("remixsid-secret-value"));
    }

    #[test]
    fn parses_web_token_success_without_exposing_it() {
        let body = r#"{"type":"okay","data":{"access_token":"vk1.test-secret-token","expires":2000000000,"user_id":42,"logout_hash":"secret-hash"}}"#;
        let token = parse_web_token_response(200, body).unwrap();
        assert_eq!(token.expires, 2_000_000_000);
        assert_eq!(token.user_id, 42);
        let debug = format!("{:?}", token);
        assert!(debug.contains("[redacted]"));
        assert!(!debug.contains("vk1.test-secret-token"));
        assert!(!debug.contains("secret-hash"));
    }

    #[test]
    fn web_token_errors_are_safe() {
        let unauthorized =
            r#"{"type":"error","error_code":"unauthorized","error_info":"unauthorized"}"#;
        assert!(matches!(
            parse_web_token_response(200, unauthorized),
            Err(VkError::SessionExpired)
        ));
        let rejected = r#"{"type":"error","error_code":"invalid_request","error_info":"bad secret-like-value"}"#;
        let err = parse_web_token_response(200, rejected).unwrap_err();
        assert_eq!(err, VkError::WebTokenRejected);
        assert!(!format!("{}", err).contains("secret-like-value"));
        assert!(matches!(
            parse_web_token_response(500, "oops"),
            Err(VkError::HttpStatus { status: 500 })
        ));
        let invalid_json = parse_web_token_response(200, "not-json-secret-token").unwrap_err();
        assert_eq!(invalid_json, VkError::WebTokenRejected);
        assert!(!format!("{}", invalid_json).contains("secret-token"));
    }

    #[test]
    fn secret_service_roundtrip_survives_new_handle() {
        let temp = test_keyring();
        temp.keyring.clear_cookies().ok();
        assert_eq!(temp.keyring.has_session().unwrap(), false);
        let cookies = SessionCookies::new("test-p-value", "test-remixsid-value");
        temp.keyring.store_cookies(&cookies).unwrap();
        assert!(temp.keyring.has_session().unwrap());

        // A fresh handle with identical attributes simulates a process restart.
        let restarted = temp.new_handle();
        let restored = restarted.load_cookies().unwrap().expect("restored cookies");
        assert_eq!(restored.p, cookies.p);
        assert_eq!(restored.remixsid, cookies.remixsid);

        restarted.clear_cookies().unwrap();
        assert_eq!(restarted.load_cookies().unwrap(), None);
        assert_eq!(restarted.has_session().unwrap(), false);
    }

    #[derive(Clone)]
    struct MockResponse {
        status: u16,
        body: String,
    }

    struct MockWebTokenServer {
        url: String,
        requests: Arc<AtomicU64>,
        cookie_header_ok: Arc<AtomicU64>,
        stop: Arc<AtomicBool>,
        join: Option<JoinHandle<()>>,
    }

    impl MockWebTokenServer {
        fn start(responses: Vec<MockResponse>) -> Self {
            let listener = TcpListener::bind("127.0.0.1:0").expect("bind mock server");
            listener.set_nonblocking(true).expect("nonblocking");
            let addr = listener.local_addr().expect("local addr");
            let requests = Arc::new(AtomicU64::new(0));
            let cookie_header_ok = Arc::new(AtomicU64::new(0));
            let stop = Arc::new(AtomicBool::new(false));
            let queue = Arc::new(Mutex::new(VecDeque::from(responses)));
            let last_response = queue
                .lock()
                .unwrap()
                .back()
                .cloned()
                .unwrap_or(MockResponse {
                    status: 200,
                    body: "{}".to_string(),
                });
            let requests_for_thread = Arc::clone(&requests);
            let cookie_for_thread = Arc::clone(&cookie_header_ok);
            let stop_for_thread = Arc::clone(&stop);
            let join = thread::spawn(move || {
                while !stop_for_thread.load(Ordering::SeqCst) {
                    match listener.accept() {
                        Ok((mut stream, _)) => {
                            stream.set_read_timeout(Some(Duration::from_secs(2))).ok();
                            let mut data = Vec::new();
                            let mut buf = [0u8; 2048];
                            loop {
                                match stream.read(&mut buf) {
                                    Ok(0) => break,
                                    Ok(n) => {
                                        data.extend_from_slice(&buf[..n]);
                                        if data.windows(4).any(|w| w == b"\r\n\r\n") {
                                            break;
                                        }
                                    }
                                    Err(_) => break,
                                }
                            }
                            let text = String::from_utf8_lossy(&data).to_ascii_lowercase();
                            if text.contains("cookie:")
                                && text.contains("p=")
                                && text.contains("remixsid=")
                            {
                                cookie_for_thread.fetch_add(1, Ordering::SeqCst);
                            }
                            requests_for_thread.fetch_add(1, Ordering::SeqCst);
                            let response = queue
                                .lock()
                                .unwrap()
                                .pop_front()
                                .unwrap_or_else(|| last_response.clone());
                            let body = response.body.as_bytes();
                            let reason = if response.status == 200 {
                                "OK"
                            } else {
                                "ERROR"
                            };
                            let head = format!(
                                "HTTP/1.1 {} {}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                                response.status,
                                reason,
                                body.len()
                            );
                            let _ = stream.write_all(head.as_bytes());
                            let _ = stream.write_all(body);
                            let _ = stream.flush();
                        }
                        Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                            thread::sleep(Duration::from_millis(5));
                        }
                        Err(_) => break,
                    }
                }
            });
            Self {
                url: format!("http://{addr}/web_token"),
                requests,
                cookie_header_ok,
                stop,
                join: Some(join),
            }
        }
    }

    impl Drop for MockWebTokenServer {
        fn drop(&mut self) {
            self.stop.store(true, Ordering::SeqCst);
            if let Some(join) = self.join.take() {
                let _ = join.join();
            }
        }
    }

    fn test_client() -> Client {
        Client::builder()
            .timeout(Duration::from_secs(3))
            .connect_timeout(Duration::from_secs(1))
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .expect("test client")
    }

    fn token_response(token: &str, expires: i64) -> MockResponse {
        MockResponse {
            status: 200,
            body: format!(
                r#"{{"type":"okay","data":{{"access_token":"{token}","expires":{expires},"user_id":42}}}}"#
            ),
        }
    }

    #[tokio::test]
    async fn async_web_token_exchange_caches_and_refreshes() {
        let temp = test_keyring();
        temp.keyring
            .store_cookies(&SessionCookies::new("test-p", "test-remixsid"))
            .unwrap();
        let expires = now_unix() + 900;
        let server = MockWebTokenServer::start(vec![
            token_response("test-token-1", expires),
            token_response("test-token-2", expires),
        ]);
        let manager = VkSessionManager::with_test_config(
            test_client(),
            server.url.clone(),
            temp.new_handle(),
            60,
        );

        let first = manager.token(false).await.unwrap();
        assert_eq!(first, "test-token-1");
        assert_eq!(server.requests.load(Ordering::SeqCst), 1);
        assert_eq!(server.cookie_header_ok.load(Ordering::SeqCst), 1);

        // Cached token is reused without another HTTP request.
        let second = manager.token(false).await.unwrap();
        assert_eq!(second, "test-token-1");
        assert_eq!(server.requests.load(Ordering::SeqCst), 1);

        // Force refresh performs a new async exchange.
        let third = manager.token(true).await.unwrap();
        assert_eq!(third, "test-token-2");
        assert_eq!(server.requests.load(Ordering::SeqCst), 2);
    }

    #[tokio::test]
    async fn async_web_token_network_error_keeps_cookies() {
        let temp = test_keyring();
        let cookies = SessionCookies::new("test-p-keep", "test-remixsid-keep");
        temp.keyring.store_cookies(&cookies).unwrap();
        let manager = VkSessionManager::with_test_config(
            test_client(),
            "http://127.0.0.1:1/web_token".to_string(),
            temp.new_handle(),
            60,
        );
        let error = manager.token(false).await.unwrap_err();
        assert_eq!(error, VkError::WebTokenRequestFailed);
        let still_there = temp.keyring.load_cookies().unwrap().expect("cookies kept");
        assert_eq!(still_there.p, cookies.p);
        assert_eq!(still_there.remixsid, cookies.remixsid);
        assert!(temp.keyring.has_session().unwrap());
    }

    #[tokio::test]
    async fn async_web_token_auth_error_keeps_cookies() {
        let temp = test_keyring();
        let cookies = SessionCookies::new("test-p-auth", "test-remixsid-auth");
        temp.keyring.store_cookies(&cookies).unwrap();
        let server = MockWebTokenServer::start(vec![MockResponse {
            status: 200,
            body: r#"{"type":"error","error_code":"unauthorized","error_info":"unauthorized"}"#
                .to_string(),
        }]);
        let manager = VkSessionManager::with_test_config(
            test_client(),
            server.url.clone(),
            temp.new_handle(),
            60,
        );
        assert_eq!(
            manager.token(false).await.unwrap_err(),
            VkError::SessionExpired
        );
        assert!(temp.keyring.has_session().unwrap());
        let still_there = temp.keyring.load_cookies().unwrap().expect("cookies kept");
        assert_eq!(still_there.p, cookies.p);
    }

    #[tokio::test]
    async fn async_empty_storage_returns_not_connected_without_network() {
        let temp = test_keyring();
        temp.keyring.clear_cookies().ok();
        let server =
            MockWebTokenServer::start(vec![token_response("unused-token", now_unix() + 900)]);
        let manager = VkSessionManager::with_test_config(
            test_client(),
            server.url.clone(),
            temp.new_handle(),
            60,
        );
        assert_eq!(
            manager.token(false).await.unwrap_err(),
            VkError::NotConnected
        );
        assert_eq!(server.requests.load(Ordering::SeqCst), 0);
    }

    #[tokio::test]
    async fn concurrent_cached_token_requests_reuse_single_exchange() {
        let temp = test_keyring();
        temp.keyring
            .store_cookies(&SessionCookies::new(
                "test-p-concurrent",
                "test-remixsid-concurrent",
            ))
            .unwrap();
        let server = MockWebTokenServer::start(vec![token_response(
            "test-token-concurrent",
            now_unix() + 900,
        )]);
        let manager = Arc::new(VkSessionManager::with_test_config(
            test_client(),
            server.url.clone(),
            temp.new_handle(),
            60,
        ));
        let warm = manager.token(false).await.unwrap();
        assert_eq!(warm, "test-token-concurrent");
        let (a, b, c, d) = tokio::join!(
            manager.token(false),
            manager.token(false),
            manager.token(false),
            manager.token(false)
        );
        assert_eq!(a.unwrap(), "test-token-concurrent");
        assert_eq!(b.unwrap(), "test-token-concurrent");
        assert_eq!(c.unwrap(), "test-token-concurrent");
        assert_eq!(d.unwrap(), "test-token-concurrent");
        assert_eq!(server.requests.load(Ordering::SeqCst), 1);
    }
}
