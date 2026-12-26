//! Async HTTP transport, URL validation and rate limiting for SoundCloud.
//!
//! Production code uses async `reqwest` with rustls, HTTPS-only, no redirects
//! and no cookie store. Unit/integration tests inject the mockable
//! `SoundCloudTransport` trait instead of touching the network.

use std::fmt;
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use async_trait::async_trait;
use reqwest::Url;
use serde_json::Value;

use crate::soundcloud::error::SoundCloudError;

pub const OFFICIAL_API_HOST: &str = "api.soundcloud.com";
pub const WEB_API_HOST: &str = "api-v2.soundcloud.com";
pub const OFFICIAL_API_BASE: &str = "https://api.soundcloud.com";
pub const WEB_API_BASE: &str = "https://api-v2.soundcloud.com";
pub const SOUNDCLOUD_USER_AGENT: &str = "KAY Music SoundCloud Provider (https://github.com/local/kay-music)";

pub const DEFAULT_CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
pub const DEFAULT_REQUEST_TIMEOUT: Duration = Duration::from_secs(25);
pub const MAX_RESPONSE_BYTES: usize = 10 * 1024 * 1024;

const ARTWORK_HOSTS: &[&str] = &["i1.sndcdn.com", "a1.sndcdn.com"];

/// Injectable base endpoints. Production uses the SoundCloud hosts; tests use
/// the same endpoints with a mock transport, never a real network.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SoundCloudEndpoints {
    pub official_api_base: String,
    pub web_api_base: String,
}

impl Default for SoundCloudEndpoints {
    fn default() -> Self {
        Self {
            official_api_base: OFFICIAL_API_BASE.to_string(),
            web_api_base: WEB_API_BASE.to_string(),
        }
    }
}

impl SoundCloudEndpoints {
    /// Creates endpoints after validating that both bases are HTTPS roots on
    /// the expected SoundCloud hosts.
    pub fn new(
        official_api_base: impl Into<String>,
        web_api_base: impl Into<String>,
    ) -> Result<Self, SoundCloudError> {
        let endpoints = Self {
            official_api_base: official_api_base.into(),
            web_api_base: web_api_base.into(),
        };
        endpoints.validate()?;
        Ok(endpoints)
    }

    pub fn validate(&self) -> Result<(), SoundCloudError> {
        validate_api_base(&self.official_api_base, OFFICIAL_API_HOST)?;
        validate_api_base(&self.web_api_base, WEB_API_HOST)?;
        Ok(())
    }
}

/// Validates an absolute SoundCloud API URL: HTTPS, default port, no
/// credentials, exact expected host. Used for base URLs and `next_href`.
pub fn validate_api_url(raw: &str, expected_host: &str) -> Result<Url, SoundCloudError> {
    let url = Url::parse(raw.trim()).map_err(|_| SoundCloudError::InvalidUrl)?;
    if url.scheme() != "https" {
        return Err(SoundCloudError::InvalidUrl);
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err(SoundCloudError::InvalidUrl);
    }
    if url.port_or_known_default() != Some(443) {
        return Err(SoundCloudError::InvalidUrl);
    }
    let host = url.host_str().ok_or(SoundCloudError::InvalidUrl)?;
    if !host.eq_ignore_ascii_case(expected_host) {
        return Err(SoundCloudError::InvalidUrl);
    }
    Ok(url)
}

fn validate_api_base(raw: &str, expected_host: &str) -> Result<(), SoundCloudError> {
    let url = validate_api_url(raw, expected_host)?;
    if url.path() != "/" && !url.path().is_empty() {
        return Err(SoundCloudError::InvalidUrl);
    }
    if url.query().is_some() || url.fragment().is_some() {
        return Err(SoundCloudError::InvalidUrl);
    }
    Ok(())
}

/// Validates a public artwork URL. Only SoundCloud artwork CDN hosts are
/// allowed; signed query strings are stripped by callers before caching.
pub fn validate_artwork_url(raw: &str) -> Option<Url> {
    let url = Url::parse(raw.trim()).ok()?;
    if url.scheme() != "https"
        || !url.username().is_empty()
        || url.password().is_some()
        || url.port_or_known_default() != Some(443)
    {
        return None;
    }
    let host = url.host_str()?.to_ascii_lowercase();
    if !ARTWORK_HOSTS.iter().any(|allowed| host == *allowed) {
        return None;
    }
    Some(url)
}

/// Parses `Retry-After` as a non-negative number of seconds. HTTP-date values
/// are intentionally not guessed; callers fall back to their own backoff.
pub fn parse_retry_after(value: Option<&str>) -> Option<u64> {
    value
        .map(str::trim)
        .filter(|text| !text.is_empty())
        .and_then(|text| text.parse::<u64>().ok())
}

/// Minimal HTTP response used by the transport abstraction.
#[derive(Clone, PartialEq, Eq)]
pub struct HttpResponse {
    pub status: u16,
    pub retry_after_sec: Option<u64>,
    pub body: String,
}

impl fmt::Debug for HttpResponse {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("HttpResponse")
            .field("status", &self.status)
            .field("retry_after_sec", &self.retry_after_sec)
            .field("body_len", &self.body.len())
            .finish()
    }
}

/// Mockable HTTP transport. Headers are passed as owned pairs so async trait
/// futures stay object-safe; values are never logged by this module.
#[async_trait]
pub trait SoundCloudTransport: Send + Sync {
    async fn get(
        &self,
        url: &str,
        headers: &[(String, String)],
    ) -> Result<HttpResponse, SoundCloudError>;

    /// POST `application/x-www-form-urlencoded` body. Default implementation
    /// returns `Unsupported` so existing GET-only mocks remain compatible.
    async fn post_form(
        &self,
        _url: &str,
        _headers: &[(String, String)],
        _body: &str,
    ) -> Result<HttpResponse, SoundCloudError> {
        Err(SoundCloudError::Unsupported)
    }

    /// POST with an empty body (used for `/disconnect`).
    async fn post_empty(
        &self,
        _url: &str,
        _headers: &[(String, String)],
    ) -> Result<HttpResponse, SoundCloudError> {
        Err(SoundCloudError::Unsupported)
    }
}

/// Production async `reqwest` transport. HTTPS-only, redirects disabled, no
/// cookie store, bounded timeouts and response size.
pub struct ReqwestTransport {
    client: reqwest::Client,
}

impl fmt::Debug for ReqwestTransport {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("ReqwestTransport { client: \"[redacted]\" }")
    }
}

impl ReqwestTransport {
    pub fn new(client: reqwest::Client) -> Self {
        Self { client }
    }
}

/// Builds the shared async HTTP client for SoundCloud. No blocking client, no
/// redirects (credentials must never be forwarded to another host).
pub fn build_http_client() -> Result<reqwest::Client, SoundCloudError> {
    reqwest::Client::builder()
        .connect_timeout(DEFAULT_CONNECT_TIMEOUT)
        .timeout(DEFAULT_REQUEST_TIMEOUT)
        .user_agent(SOUNDCLOUD_USER_AGENT)
        .https_only(true)
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| SoundCloudError::Transport)
}

impl ReqwestTransport {
    async fn finish_response(
        response: reqwest::Response,
    ) -> Result<HttpResponse, SoundCloudError> {
        let status = response.status().as_u16();
        let retry_after_sec = parse_retry_after(
            response
                .headers()
                .get("retry-after")
                .and_then(|value| value.to_str().ok()),
        );
        if let Some(length) = response.content_length() {
            if length > MAX_RESPONSE_BYTES as u64 {
                return Err(SoundCloudError::UnexpectedResponse);
            }
        }
        let body = response.text().await.map_err(|_| SoundCloudError::Transport)?;
        if body.len() > MAX_RESPONSE_BYTES {
            return Err(SoundCloudError::UnexpectedResponse);
        }
        Ok(HttpResponse {
            status,
            retry_after_sec,
            body,
        })
    }
}

#[async_trait]
impl SoundCloudTransport for ReqwestTransport {
    async fn get(
        &self,
        url: &str,
        headers: &[(String, String)],
    ) -> Result<HttpResponse, SoundCloudError> {
        let mut request = self.client.get(url);
        for (name, value) in headers {
            request = request.header(name.as_str(), value.as_str());
        }
        let response = request.send().await.map_err(|_| SoundCloudError::Transport)?;
        Self::finish_response(response).await
    }

    async fn post_form(
        &self,
        url: &str,
        headers: &[(String, String)],
        body: &str,
    ) -> Result<HttpResponse, SoundCloudError> {
        let mut request = self.client.post(url).body(body.to_string());
        for (name, value) in headers {
            request = request.header(name.as_str(), value.as_str());
        }
        let response = request.send().await.map_err(|_| SoundCloudError::Transport)?;
        Self::finish_response(response).await
    }

    async fn post_empty(
        &self,
        url: &str,
        headers: &[(String, String)],
    ) -> Result<HttpResponse, SoundCloudError> {
        let mut request = self.client.post(url);
        for (name, value) in headers {
            request = request.header(name.as_str(), value.as_str());
        }
        let response = request.send().await.map_err(|_| SoundCloudError::Transport)?;
        Self::finish_response(response).await
    }
}

/// Confirmation that a header/request identifier is not persisted or logged.
/// The HTTP layer never logs URLs or header values; this constant documents
/// the safety contract for callers.
pub const SENSITIVE_HEADER_NAMES: &[&str] = &["authorization", "cookie", "set-cookie"];

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0)
}

#[derive(Debug, Clone, Copy)]
pub struct RateLimitConfig {
    pub capacity: f64,
    pub refill_per_sec: f64,
}

impl Default for RateLimitConfig {
    fn default() -> Self {
        // Conservative default: burst 30, average 30 requests/minute.
        Self {
            capacity: 30.0,
            refill_per_sec: 0.5,
        }
    }
}

struct BucketState {
    tokens: f64,
    last_refill_ms: u64,
}

/// Small token-bucket rate limiter. It does not sleep or spin; when the bucket
/// is empty it returns `RateLimited` with `retry_after_sec`, leaving retry
/// policy (backoff/jitter) to the caller.
pub struct RateLimiter {
    config: RateLimitConfig,
    state: Mutex<BucketState>,
}

impl fmt::Debug for RateLimiter {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("RateLimiter")
            .field("capacity", &self.config.capacity)
            .field("refill_per_sec", &self.config.refill_per_sec)
            .finish()
    }
}

impl RateLimiter {
    pub fn new(config: RateLimitConfig) -> Self {
        Self {
            config,
            state: Mutex::new(BucketState {
                tokens: config.capacity,
                last_refill_ms: 0,
            }),
        }
    }

    pub fn try_acquire(&self) -> Result<(), SoundCloudError> {
        self.try_acquire_at(now_ms())
    }

    pub fn try_acquire_at(&self, now_ms: u64) -> Result<(), SoundCloudError> {
        let mut state = self
            .state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if now_ms > state.last_refill_ms {
            let elapsed_sec = (now_ms - state.last_refill_ms) as f64 / 1000.0;
            state.tokens =
                (state.tokens + elapsed_sec * self.config.refill_per_sec).min(self.config.capacity);
            state.last_refill_ms = now_ms;
        }
        if state.tokens >= 1.0 {
            state.tokens -= 1.0;
            return Ok(());
        }
        let missing = 1.0 - state.tokens;
        let retry_after_sec = if self.config.refill_per_sec > 0.0 {
            (missing / self.config.refill_per_sec).ceil() as u64
        } else {
            u64::MAX
        };
        Err(SoundCloudError::RateLimited {
            retry_after_sec: Some(retry_after_sec.max(1)),
        })
    }
}

/// Thin JSON GET client combining transport, rate limiting and safe error
/// mapping. It never logs URLs, headers or response bodies.
pub struct SoundCloudClient {
    transport: std::sync::Arc<dyn SoundCloudTransport>,
    limiter: RateLimiter,
}

impl fmt::Debug for SoundCloudClient {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("SoundCloudClient")
            .field("transport", &"[redacted]")
            .field("limiter", &self.limiter)
            .finish()
    }
}

impl SoundCloudClient {
    pub fn new(
        transport: std::sync::Arc<dyn SoundCloudTransport>,
        limiter: RateLimiter,
    ) -> Self {
        Self { transport, limiter }
    }

    pub fn with_default_limiter(transport: std::sync::Arc<dyn SoundCloudTransport>) -> Self {
        Self::new(transport, RateLimiter::new(RateLimitConfig::default()))
    }

    pub async fn get_json(
        &self,
        url: &str,
        headers: &[(String, String)],
    ) -> Result<Value, SoundCloudError> {
        self.limiter.try_acquire()?;
        let response = self.transport.get(url, headers).await?;
        if response.status == 429 {
            return Err(SoundCloudError::RateLimited {
                retry_after_sec: response.retry_after_sec,
            });
        }
        if !(200..300).contains(&response.status) {
            return Err(SoundCloudError::from_http_status(
                response.status,
                response.retry_after_sec,
            ));
        }
        serde_json::from_str(&response.body).map_err(|_| SoundCloudError::UnexpectedResponse)
    }

    /// Rate-limited POST form returning the raw response so OAuth callers can
    /// map token-endpoint errors (`invalid_client`, `invalid_grant`, ...)
    /// without guessing from a generic HTTP error.
    pub async fn post_form_raw(
        &self,
        url: &str,
        headers: &[(String, String)],
        body: &str,
    ) -> Result<HttpResponse, SoundCloudError> {
        self.limiter.try_acquire()?;
        self.transport.post_form(url, headers, body).await
    }

    /// Rate-limited empty POST used by `POST /disconnect`.
    pub async fn post_empty_raw(
        &self,
        url: &str,
        headers: &[(String, String)],
    ) -> Result<HttpResponse, SoundCloudError> {
        self.limiter.try_acquire()?;
        self.transport.post_empty(url, headers).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_api_urls_and_rejects_lookalikes() {
        assert!(validate_api_url(
            "https://api.soundcloud.com/tracks?q=x",
            OFFICIAL_API_HOST
        )
        .is_ok());
        assert!(validate_api_url(
            "https://api-v2.soundcloud.com/search/tracks?q=x",
            WEB_API_HOST
        )
        .is_ok());
        for bad in [
            "http://api.soundcloud.com/tracks",
            "https://api.soundcloud.com.evil.example/tracks",
            "https://user:pass@api.soundcloud.com/tracks",
            "https://api.soundcloud.com:8443/tracks",
            "not a url",
        ] {
            assert!(validate_api_url(bad, OFFICIAL_API_HOST).is_err(), "{bad}");
        }
        assert!(validate_api_url(
            "https://api.soundcloud.com/tracks",
            WEB_API_HOST
        )
        .is_err());
    }

    #[test]
    fn validates_endpoints_bases() {
        assert!(SoundCloudEndpoints::default().official_api_base.contains("api.soundcloud.com"));
        assert!(SoundCloudEndpoints::new(
            "https://evil.example",
            WEB_API_BASE
        )
        .is_err());
        assert!(SoundCloudEndpoints::new(
            "https://api.soundcloud.com/extra",
            WEB_API_BASE
        )
        .is_err());
    }

    #[test]
    fn validates_artwork_hosts() {
        assert!(validate_artwork_url("https://i1.sndcdn.com/artworks-x-t500x500.jpg").is_some());
        assert!(validate_artwork_url("https://a1.sndcdn.com/avatars-x-large.jpg").is_some());
        assert!(validate_artwork_url("http://i1.sndcdn.com/a.jpg").is_none());
        assert!(validate_artwork_url("https://i1.sndcdn.com.evil.example/a.jpg").is_none());
        assert!(validate_artwork_url("https://example.com/a.jpg").is_none());
    }

    #[test]
    fn parses_retry_after_seconds() {
        assert_eq!(parse_retry_after(Some("120")), Some(120));
        assert_eq!(parse_retry_after(Some(" 7 ")), Some(7));
        assert_eq!(parse_retry_after(Some("Wed, 21 Oct 2026 07:28:00 GMT")), None);
        assert_eq!(parse_retry_after(None), None);
    }

    #[test]
    fn rate_limiter_refills_and_reports_retry_after() {
        let limiter = RateLimiter::new(RateLimitConfig {
            capacity: 2.0,
            refill_per_sec: 1.0,
        });
        let start = 1_000_000u64;
        assert!(limiter.try_acquire_at(start).is_ok());
        assert!(limiter.try_acquire_at(start).is_ok());
        assert_eq!(
            limiter.try_acquire_at(start),
            Err(SoundCloudError::RateLimited {
                retry_after_sec: Some(1)
            })
        );
        assert!(limiter.try_acquire_at(start + 1000).is_ok());
    }
}
