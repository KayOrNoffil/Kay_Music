//! SoundCloud OAuth 2.1 Authorization Code + PKCE (S256) — SC-02B.
//!
//! This module implements PKCE generation, callback validation, a loopback
//! HTTP callback server bound to 127.0.0.1, token exchange, account lookup and
//! disconnect. No real credentials or OAuth requests are performed in tests;
//! the HTTP transport is mockable through `SoundCloudTransport`.

use std::collections::HashSet;
use std::fmt;
use std::io::{Read, Write};
use std::net::{Ipv4Addr, SocketAddr, TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use async_trait::async_trait;
use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use rand::TryRngCore;
use rand::rngs::OsRng;
use reqwest::Url;
use serde_json::Value;
use sha2::{Digest, Sha256};

use crate::soundcloud::error::SoundCloudError;
use crate::soundcloud::http::{
    HttpResponse, RateLimiter, SoundCloudClient, SoundCloudTransport,
};
use crate::soundcloud::session::{
    SoundCloudAppCredentials, SoundCloudSession, SoundCloudSessionManager,
    SoundCloudTokenRefresher,
};

pub const SOUNDCLOUD_AUTHORIZE_URL: &str = "https://secure.soundcloud.com/authorize";
pub const SOUNDCLOUD_TOKEN_URL: &str = "https://secure.soundcloud.com/oauth/token";
pub const SOUNDCLOUD_DISCONNECT_URL: &str = "https://api.soundcloud.com/disconnect";
pub const SOUNDCLOUD_ME_URL: &str = "https://api.soundcloud.com/me";
pub const DEFAULT_OAUTH_TIMEOUT: Duration = Duration::from_secs(600);

const MAX_REQUEST_BYTES: usize = 8 * 1024;
const MAX_POST_BODY_BYTES: usize = 4 * 1024;

pub fn current_unix_time() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_secs())
        .unwrap_or(0)
}

fn random_base64url(bytes_len: usize) -> Result<String, SoundCloudError> {
    let mut bytes = vec![0u8; bytes_len];
    OsRng
        .try_fill_bytes(&mut bytes)
        .map_err(|_| SoundCloudError::OAuthRandomUnavailable)?;
    Ok(URL_SAFE_NO_PAD.encode(bytes))
}

/// Generates a cryptographically secure PKCE code verifier (43 chars,
/// unreserved base64url characters, within RFC 7636 43..=128 range).
pub fn generate_code_verifier() -> Result<String, SoundCloudError> {
    random_base64url(32)
}

/// S256 code challenge: BASE64URL(SHA256(code_verifier)).
pub fn compute_code_challenge(verifier: &str) -> String {
    let digest = Sha256::digest(verifier.as_bytes());
    URL_SAFE_NO_PAD.encode(digest)
}

/// Generates a random OAuth state value.
pub fn generate_state() -> Result<String, SoundCloudError> {
    random_base64url(32)
}

#[derive(Clone, PartialEq, Eq)]
pub struct OAuthPkce {
    code_verifier: String,
    code_challenge: String,
    state: String,
}

impl fmt::Debug for OAuthPkce {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("OAuthPkce")
            .field("code_verifier", &"[redacted]")
            .field("code_challenge", &"[redacted]")
            .field("state", &"[redacted]")
            .finish()
    }
}

impl OAuthPkce {
    pub fn generate() -> Result<Self, SoundCloudError> {
        let code_verifier = generate_code_verifier()?;
        let code_challenge = compute_code_challenge(&code_verifier);
        let state = generate_state()?;
        Ok(Self {
            code_verifier,
            code_challenge,
            state,
        })
    }

    pub fn code_verifier(&self) -> &str {
        &self.code_verifier
    }

    pub fn code_challenge(&self) -> &str {
        &self.code_challenge
    }

    pub fn state(&self) -> &str {
        &self.state
    }
}

/// Builds the official SoundCloud authorization URL. No client_secret and no
/// invented scopes are included (Guide authorize URL omits `scope`).
pub fn build_authorize_url(
    client_id: &str,
    redirect_uri: &str,
    pkce: &OAuthPkce,
) -> Result<String, SoundCloudError> {
    if client_id.trim().is_empty() {
        return Err(SoundCloudError::InvalidCredentials);
    }
    validate_redirect_uri(redirect_uri)?;
    let mut url = Url::parse(SOUNDCLOUD_AUTHORIZE_URL).map_err(|_| SoundCloudError::InvalidUrl)?;
    {
        let mut pairs = url.query_pairs_mut();
        pairs.append_pair("client_id", client_id.trim());
        pairs.append_pair("redirect_uri", redirect_uri);
        pairs.append_pair("response_type", "code");
        pairs.append_pair("code_challenge", pkce.code_challenge());
        pairs.append_pair("code_challenge_method", "S256");
        pairs.append_pair("state", pkce.state());
    }
    Ok(url.to_string())
}

fn validate_redirect_uri(redirect_uri: &str) -> Result<Url, SoundCloudError> {
    let url = Url::parse(redirect_uri.trim()).map_err(|_| SoundCloudError::InvalidUrl)?;
    if url.scheme() != "http" && url.scheme() != "https" {
        return Err(SoundCloudError::InvalidUrl);
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err(SoundCloudError::InvalidUrl);
    }
    if url.host_str().map(str::is_empty).unwrap_or(true)
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err(SoundCloudError::InvalidUrl);
    }
    Ok(url)
}

fn percent_encode_component(input: &str) -> String {
    let mut output = String::with_capacity(input.len());
    for byte in input.as_bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                output.push(*byte as char);
            }
            other => output.push_str(&format!("%{other:02X}")),
        }
    }
    output
}

fn form_urlencode(pairs: &[(&str, &str)]) -> String {
    pairs
        .iter()
        .map(|(key, value)| {
            format!(
                "{}={}",
                percent_encode_component(key),
                percent_encode_component(value)
            )
        })
        .collect::<Vec<_>>()
        .join("&")
}

fn hex_value(byte: u8) -> Option<u8> {
    match byte {
        b'0'..=b'9' => Some(byte - b'0'),
        b'a'..=b'f' => Some(byte - b'a' + 10),
        b'A'..=b'F' => Some(byte - b'A' + 10),
        _ => None,
    }
}

fn percent_decode(input: &str) -> Result<String, SoundCloudError> {
    let bytes = input.as_bytes();
    let mut output = Vec::with_capacity(bytes.len());
    let mut index = 0usize;
    while index < bytes.len() {
        match bytes[index] {
            b'+' => {
                output.push(b' ');
                index += 1;
            }
            b'%' => {
                if index + 2 >= bytes.len() {
                    return Err(SoundCloudError::OAuthCallbackInvalid);
                }
                let high = hex_value(bytes[index + 1])
                    .ok_or(SoundCloudError::OAuthCallbackInvalid)?;
                let low = hex_value(bytes[index + 2])
                    .ok_or(SoundCloudError::OAuthCallbackInvalid)?;
                output.push((high << 4) | low);
                index += 3;
            }
            other => {
                output.push(other);
                index += 1;
            }
        }
    }
    String::from_utf8(output).map_err(|_| SoundCloudError::OAuthCallbackInvalid)
}

/// Redacted OAuth callback parameters. `Debug` never prints code or state.
#[derive(Clone, PartialEq, Eq, Default)]
pub struct OAuthCallbackParams {
    pub code: Option<String>,
    pub state: Option<String>,
    pub error: Option<String>,
    pub error_description: Option<String>,
}

impl fmt::Debug for OAuthCallbackParams {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("OAuthCallbackParams")
            .field("code", &self.code.as_ref().map(|_| "[redacted]"))
            .field("state", &self.state.as_ref().map(|_| "[redacted]"))
            .field("error", &self.error)
            .field(
                "error_description",
                &self.error_description.as_ref().map(|_| "[redacted]"),
            )
            .finish()
    }
}

pub fn parse_urlencoded_pairs(input: &str) -> Result<Vec<(String, String)>, SoundCloudError> {
    let mut pairs = Vec::new();
    for segment in input.split('&') {
        if segment.is_empty() {
            continue;
        }
        let (raw_key, raw_value) = match segment.split_once('=') {
            Some((key, value)) => (key, value),
            None => (segment, ""),
        };
        let key = percent_decode(raw_key)?;
        let value = percent_decode(raw_value)?;
        if key.is_empty() {
            return Err(SoundCloudError::OAuthCallbackInvalid);
        }
        pairs.push((key, value));
    }
    Ok(pairs)
}

pub fn parse_callback_params(
    query: &str,
    body: Option<&str>,
) -> Result<OAuthCallbackParams, SoundCloudError> {
    let mut params = OAuthCallbackParams::default();
    let mut seen = HashSet::new();
    let query = query.strip_prefix('?').unwrap_or(query);
    for (key, value) in parse_urlencoded_pairs(query)?
        .into_iter()
        .chain(parse_urlencoded_pairs(body.unwrap_or(""))?)
    {
        let known = matches!(
            key.as_str(),
            "code" | "state" | "error" | "error_description"
        );
        if !known {
            continue;
        }
        if !seen.insert(key.clone()) {
            return Err(SoundCloudError::OAuthCallbackInvalid);
        }
        match key.as_str() {
            "code" => params.code = Some(value),
            "state" => params.state = Some(value),
            "error" => params.error = Some(value),
            "error_description" => params.error_description = Some(value),
            _ => {}
        }
    }
    Ok(params)
}

fn constant_time_eq(left: &str, right: &str) -> bool {
    let left = left.as_bytes();
    let right = right.as_bytes();
    if left.len() != right.len() {
        return false;
    }
    let mut diff = 0u8;
    for (a, b) in left.iter().zip(right.iter()) {
        diff |= a ^ b;
    }
    diff == 0
}

#[derive(Clone, PartialEq, Eq)]
pub enum OAuthCallbackOutcome {
    Code { code: String },
    Error { error: String },
}

impl fmt::Debug for OAuthCallbackOutcome {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Code { .. } => f.write_str("OAuthCallbackOutcome::Code { code: \"[redacted]\" }"),
            Self::Error { error } => f
                .debug_struct("OAuthCallbackOutcome::Error")
                .field("error", error)
                .finish(),
        }
    }
}

fn callback_error(error: &str) -> SoundCloudError {
    if error.eq_ignore_ascii_case("access_denied") {
        SoundCloudError::OAuthCancelled
    } else {
        SoundCloudError::OAuthCallbackError
    }
}

pub fn validate_callback_params(
    expected_state: &str,
    params: &OAuthCallbackParams,
) -> Result<OAuthCallbackOutcome, SoundCloudError> {
    let state = params
        .state
        .as_deref()
        .filter(|value| !value.is_empty())
        .ok_or(SoundCloudError::OAuthStateMismatch)?;
    if !constant_time_eq(state, expected_state) {
        return Err(SoundCloudError::OAuthStateMismatch);
    }
    if let Some(error) = params.error.as_deref() {
        if error.trim().is_empty() {
            return Err(SoundCloudError::OAuthCallbackInvalid);
        }
        return Ok(OAuthCallbackOutcome::Error {
            error: error.to_string(),
        });
    }
    let code = params
        .code
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .ok_or(SoundCloudError::OAuthCallbackInvalid)?;
    Ok(OAuthCallbackOutcome::Code {
        code: code.to_string(),
    })
}

/// One-time authorization grant consumed by token exchange.
#[derive(PartialEq, Eq)]
pub struct OAuthGrant {
    code: String,
    code_verifier: String,
    redirect_uri: String,
}

impl fmt::Debug for OAuthGrant {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("OAuthGrant")
            .field("code", &"[redacted]")
            .field("code_verifier", &"[redacted]")
            .field("redirect_uri", &self.redirect_uri)
            .finish()
    }
}

/// One authorization attempt. `consume_callback`/`consume_outcome` can be
/// called at most once; repeated use is rejected with `OAuthCodeAlreadyUsed`.
pub struct OAuthFlow {
    pkce: OAuthPkce,
    redirect_uri: String,
    consumed: Mutex<bool>,
}

impl fmt::Debug for OAuthFlow {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("OAuthFlow")
            .field("pkce", &self.pkce)
            .field("redirect_uri", &self.redirect_uri)
            .field("consumed", &self.consumed.lock().map(|v| *v).unwrap_or(true))
            .finish()
    }
}

impl OAuthFlow {
    pub fn start(redirect_uri: impl Into<String>) -> Result<Self, SoundCloudError> {
        let redirect_uri = redirect_uri.into();
        validate_redirect_uri(&redirect_uri)?;
        Ok(Self {
            pkce: OAuthPkce::generate()?,
            redirect_uri,
            consumed: Mutex::new(false),
        })
    }

    pub fn pkce(&self) -> &OAuthPkce {
        &self.pkce
    }

    pub fn redirect_uri(&self) -> &str {
        &self.redirect_uri
    }

    pub fn authorize_url(&self, client_id: &str) -> Result<String, SoundCloudError> {
        build_authorize_url(client_id, &self.redirect_uri, &self.pkce)
    }

    pub fn consume_callback(
        &self,
        params: &OAuthCallbackParams,
    ) -> Result<OAuthGrant, SoundCloudError> {
        let outcome = validate_callback_params(self.pkce.state(), params)?;
        self.consume_outcome(outcome)
    }

    pub fn consume_outcome(
        &self,
        outcome: OAuthCallbackOutcome,
    ) -> Result<OAuthGrant, SoundCloudError> {
        let mut consumed = self
            .consumed
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if *consumed {
            return Err(SoundCloudError::OAuthCodeAlreadyUsed);
        }
        *consumed = true;
        match outcome {
            OAuthCallbackOutcome::Code { code } => {
                let code = code.trim().to_string();
                if code.is_empty() {
                    return Err(SoundCloudError::OAuthCallbackInvalid);
                }
                Ok(OAuthGrant {
                    code,
                    code_verifier: self.pkce.code_verifier.clone(),
                    redirect_uri: self.redirect_uri.clone(),
                })
            }
            OAuthCallbackOutcome::Error { error } => Err(callback_error(&error)),
        }
    }
}

/// Loopback HTTP callback server bound exclusively to 127.0.0.1.
pub struct LoopbackCallbackServer {
    listener: TcpListener,
    redirect_uri: String,
    path: String,
}

impl fmt::Debug for LoopbackCallbackServer {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("LoopbackCallbackServer")
            .field("redirect_uri", &self.redirect_uri)
            .finish()
    }
}

impl LoopbackCallbackServer {
    pub fn bind(redirect_uri: &str) -> Result<Self, SoundCloudError> {
        let mut url = Url::parse(redirect_uri.trim()).map_err(|_| SoundCloudError::InvalidUrl)?;
        if url.scheme() != "http" {
            return Err(SoundCloudError::InvalidUrl);
        }
        if url.host_str() != Some("127.0.0.1") {
            return Err(SoundCloudError::InvalidUrl);
        }
        if !url.username().is_empty() || url.password().is_some() {
            return Err(SoundCloudError::InvalidUrl);
        }
        if url.query().is_some() || url.fragment().is_some() {
            return Err(SoundCloudError::InvalidUrl);
        }
        let path = url.path().to_string();
        if !path.starts_with('/') {
            return Err(SoundCloudError::InvalidUrl);
        }
        let requested_port = url.port().ok_or(SoundCloudError::InvalidUrl)?;
        let listener = TcpListener::bind(SocketAddr::from((Ipv4Addr::LOCALHOST, requested_port)))
            .map_err(|_| SoundCloudError::OAuthCallbackBindFailed)?;
        listener
            .set_nonblocking(true)
            .map_err(|_| SoundCloudError::OAuthCallbackBindFailed)?;
        let actual_port = listener
            .local_addr()
            .map_err(|_| SoundCloudError::OAuthCallbackBindFailed)?
            .port();
        url.set_port(Some(actual_port))
            .map_err(|_| SoundCloudError::InvalidUrl)?;
        Ok(Self {
            listener,
            redirect_uri: url.to_string(),
            path,
        })
    }

    pub fn redirect_uri(&self) -> &str {
        &self.redirect_uri
    }

    /// Waits for a single valid callback. Wrong paths are answered with 404
    /// and ignored; wrong state or malformed callbacks terminate with a safe
    /// error. The server never logs or echoes `code`/`state`.
    pub fn wait_for_callback(
        &self,
        expected_state: &str,
        timeout: Duration,
        cancel: &AtomicBool,
    ) -> Result<OAuthCallbackOutcome, SoundCloudError> {
        let deadline = Instant::now() + timeout;
        loop {
            if cancel.load(Ordering::SeqCst) {
                return Err(SoundCloudError::OAuthCancelled);
            }
            if Instant::now() >= deadline {
                return Err(SoundCloudError::OAuthTimeout);
            }
            match self.listener.accept() {
                Ok((stream, peer)) => {
                    if !peer.ip().is_loopback() {
                        continue;
                    }
                    stream
                        .set_nonblocking(false)
                        .map_err(|_| SoundCloudError::OAuthCallbackServerFailed)?;
                    if let Some(outcome) =
                        handle_callback_connection(stream, expected_state, &self.path)?
                    {
                        return Ok(outcome);
                    }
                }
                Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                    std::thread::sleep(Duration::from_millis(20));
                }
                Err(_) => return Err(SoundCloudError::OAuthCallbackServerFailed),
            }
        }
    }
}

fn write_http_response(stream: &mut TcpStream, status: u16, message: &str) -> std::io::Result<()> {
    let reason = match status {
        200 => "OK",
        400 => "Bad Request",
        404 => "Not Found",
        405 => "Method Not Allowed",
        413 => "Payload Too Large",
        _ => "Error",
    };
    let body = format!(
        "<!doctype html><html><head><meta charset=\"utf-8\"><title>KAY Music — SoundCloud</title></head><body><p>{message}</p></body></html>"
    );
    let response = format!(
        "HTTP/1.1 {status} {reason}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    stream.write_all(response.as_bytes())?;
    stream.flush()
}

fn find_header_end(buffer: &[u8]) -> Option<usize> {
    buffer
        .windows(4)
        .position(|window| window == b"\r\n\r\n")
}

fn header_value<'a>(headers: &'a str, name: &str) -> Option<&'a str> {
    headers.lines().skip(1).find_map(|line| {
        let (key, value) = line.split_once(':')?;
        key.trim()
            .eq_ignore_ascii_case(name)
            .then(|| value.trim())
    })
}

fn handle_callback_connection(
    mut stream: TcpStream,
    expected_state: &str,
    expected_path: &str,
) -> Result<Option<OAuthCallbackOutcome>, SoundCloudError> {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(2)));
    let mut buffer = Vec::new();
    let mut header_end = None;
    let mut chunk = [0u8; 1024];
    while header_end.is_none() {
        let read = stream
            .read(&mut chunk)
            .map_err(|_| SoundCloudError::OAuthCallbackInvalid)?;
        if read == 0 {
            break;
        }
        if buffer.len() + read > MAX_REQUEST_BYTES {
            let _ = write_http_response(&mut stream, 413, "Request too large.");
            return Err(SoundCloudError::OAuthCallbackInvalid);
        }
        buffer.extend_from_slice(&chunk[..read]);
        header_end = find_header_end(&buffer);
    }
    let Some(header_end) = header_end else {
        let _ = write_http_response(&mut stream, 400, "Invalid request.");
        return Err(SoundCloudError::OAuthCallbackInvalid);
    };
    let header_text = std::str::from_utf8(&buffer[..header_end])
        .map_err(|_| SoundCloudError::OAuthCallbackInvalid)?
        .to_string();
    let mut lines = header_text.lines();
    let request_line = lines.next().ok_or(SoundCloudError::OAuthCallbackInvalid)?;
    let mut parts = request_line.split_whitespace();
    let method = parts.next().ok_or(SoundCloudError::OAuthCallbackInvalid)?;
    let target = parts.next().ok_or(SoundCloudError::OAuthCallbackInvalid)?;
    let (path, query) = target.split_once('?').unwrap_or((target, ""));

    if path != expected_path {
        let _ = write_http_response(&mut stream, 404, "Not found.");
        return Ok(None);
    }
    if method != "GET" && method != "POST" {
        let _ = write_http_response(&mut stream, 405, "Method not allowed.");
        return Err(SoundCloudError::OAuthCallbackInvalid);
    }

    let body_start = header_end + 4;
    let body = if method == "POST" {
        let content_type = header_value(&header_text, "content-type").unwrap_or("");
        if !content_type
            .to_ascii_lowercase()
            .starts_with("application/x-www-form-urlencoded")
        {
            let _ = write_http_response(&mut stream, 400, "Invalid content type.");
            return Err(SoundCloudError::OAuthCallbackInvalid);
        }
        let content_length = header_value(&header_text, "content-length")
            .and_then(|value| value.parse::<usize>().ok())
            .ok_or(SoundCloudError::OAuthCallbackInvalid)?;
        if content_length > MAX_POST_BODY_BYTES {
            let _ = write_http_response(&mut stream, 413, "Request too large.");
            return Err(SoundCloudError::OAuthCallbackInvalid);
        }
        while buffer.len() < body_start + content_length {
            let read = stream
                .read(&mut chunk)
                .map_err(|_| SoundCloudError::OAuthCallbackInvalid)?;
            if read == 0 {
                break;
            }
            if buffer.len() + read > MAX_REQUEST_BYTES {
                let _ = write_http_response(&mut stream, 413, "Request too large.");
                return Err(SoundCloudError::OAuthCallbackInvalid);
            }
            buffer.extend_from_slice(&chunk[..read]);
        }
        if buffer.len() < body_start + content_length {
            let _ = write_http_response(&mut stream, 400, "Invalid request body.");
            return Err(SoundCloudError::OAuthCallbackInvalid);
        }
        let body_bytes = &buffer[body_start..body_start + content_length];
        Some(
            std::str::from_utf8(body_bytes)
                .map_err(|_| SoundCloudError::OAuthCallbackInvalid)?,
        )
    } else {
        None
    };

    let params = match parse_callback_params(query, body) {
        Ok(params) => params,
        Err(error) => {
            let _ = write_http_response(&mut stream, 400, "Invalid callback parameters.");
            return Err(error);
        }
    };
    let outcome = match validate_callback_params(expected_state, &params) {
        Ok(outcome) => outcome,
        Err(error) => {
            let message = match error {
                SoundCloudError::OAuthStateMismatch => "Invalid authorization state.",
                _ => "Invalid authorization callback.",
            };
            let _ = write_http_response(&mut stream, 400, message);
            return Err(error);
        }
    };
    let message = match &outcome {
        OAuthCallbackOutcome::Code { .. } => {
            "SoundCloud authorization received. You can close this tab."
        }
        OAuthCallbackOutcome::Error { .. } => "SoundCloud authorization was not completed.",
    };
    let _ = write_http_response(&mut stream, 200, message);
    Ok(Some(outcome))
}

#[derive(Clone, PartialEq, Eq)]
pub struct OAuthTokens {
    pub access_token: String,
    pub refresh_token: Option<String>,
    pub expires_in: Option<u64>,
    pub token_type: Option<String>,
    pub scope: Option<String>,
}

impl fmt::Debug for OAuthTokens {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("OAuthTokens")
            .field("access_token", &"[redacted]")
            .field(
                "refresh_token",
                &self.refresh_token.as_ref().map(|_| "[redacted]"),
            )
            .field("expires_in", &self.expires_in)
            .field("token_type", &self.token_type)
            .field("scope", &self.scope)
            .finish()
    }
}

pub fn parse_token_response(body: &str) -> Result<OAuthTokens, SoundCloudError> {
    let value: Value = serde_json::from_str(body).map_err(|_| SoundCloudError::UnexpectedResponse)?;
    let access_token = value
        .get("access_token")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|token| !token.is_empty())
        .ok_or(SoundCloudError::UnexpectedResponse)?
        .to_string();
    let refresh_token = value
        .get("refresh_token")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|token| !token.is_empty())
        .map(str::to_string);
    let expires_in = value.get("expires_in").and_then(|raw| {
        raw.as_u64().or_else(|| {
            raw.as_i64()
                .filter(|seconds| *seconds >= 0)
                .map(|seconds| seconds as u64)
        })
        .or_else(|| {
            raw.as_str()
                .and_then(|text| text.trim().parse::<u64>().ok())
        })
    });
    let token_type = value
        .get("token_type")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string);
    let scope = value
        .get("scope")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string);
    Ok(OAuthTokens {
        access_token,
        refresh_token,
        expires_in,
        token_type,
        scope,
    })
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct SoundCloudAccountInfo {
    pub account_id: Option<String>,
    pub account_name: Option<String>,
}

fn parse_account_info(value: &Value) -> SoundCloudAccountInfo {
    let account_id = value
        .get("id")
        .and_then(|id| {
            id.as_str()
                .map(str::trim)
                .filter(|text| !text.is_empty())
                .map(str::to_string)
                .or_else(|| id.as_u64().map(|number| number.to_string()))
        })
        .or_else(|| {
            value
                .get("urn")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|text| !text.is_empty())
                .map(str::to_string)
        });
    let account_name = value
        .get("username")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|text| !text.is_empty())
        .map(str::to_string);
    SoundCloudAccountInfo {
        account_id,
        account_name,
    }
}

fn oauth_error_from_response(response: &HttpResponse) -> SoundCloudError {
    let error_code = serde_json::from_str::<Value>(&response.body)
        .ok()
        .and_then(|value| {
            value
                .get("error")
                .and_then(Value::as_str)
                .map(|text| text.trim().to_ascii_lowercase())
        });
    match error_code.as_deref() {
        Some("invalid_client") | Some("unauthorized_client") => SoundCloudError::InvalidClient,
        Some("invalid_grant") => SoundCloudError::InvalidGrant,
        Some("invalid_scope") => SoundCloudError::InvalidScope,
        _ => match response.status {
            401 => SoundCloudError::AuthorizationFailed,
            400 => SoundCloudError::TokenExchangeFailed,
            status => SoundCloudError::HttpStatus { status },
        },
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DisconnectOutcome {
    Revoked,
    AlreadyInvalid,
}

/// HTTP client for SoundCloud OAuth token exchange, `/me` and `/disconnect`.
/// Uses the existing `SoundCloudClient` rate limiter and mockable transport.
pub struct SoundCloudOAuthClient {
    client: SoundCloudClient,
    used_codes: Mutex<HashSet<String>>,
}

impl fmt::Debug for SoundCloudOAuthClient {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("SoundCloudOAuthClient { client: \"[redacted]\" }")
    }
}

impl SoundCloudOAuthClient {
    pub fn new(transport: Arc<dyn SoundCloudTransport>, limiter: RateLimiter) -> Self {
        Self {
            client: SoundCloudClient::new(transport, limiter),
            used_codes: Mutex::new(HashSet::new()),
        }
    }

    pub fn with_default_limiter(transport: Arc<dyn SoundCloudTransport>) -> Self {
        Self::new(transport, RateLimiter::new(Default::default()))
    }

    /// Exchanges a one-time authorization grant. Reusing the same
    /// authorization code is rejected locally before any HTTP request.
    pub async fn exchange_code(
        &self,
        credentials: &SoundCloudAppCredentials,
        grant: OAuthGrant,
    ) -> Result<OAuthTokens, SoundCloudError> {
        credentials.validate()?;
        {
            let mut used = self
                .used_codes
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            if used.contains(&grant.code) {
                return Err(SoundCloudError::OAuthCodeAlreadyUsed);
            }
            used.insert(grant.code.clone());
        }
        let body = form_urlencode(&[
            ("grant_type", "authorization_code"),
            ("client_id", credentials.client_id.trim()),
            ("client_secret", credentials.client_secret.trim()),
            ("redirect_uri", grant.redirect_uri.trim()),
            ("code_verifier", grant.code_verifier.trim()),
            ("code", grant.code.trim()),
        ]);
        let headers = vec![
            ("Accept".to_string(), "application/json".to_string()),
            (
                "Content-Type".to_string(),
                "application/x-www-form-urlencoded".to_string(),
            ),
        ];
        let response = self
            .client
            .post_form_raw(SOUNDCLOUD_TOKEN_URL, &headers, &body)
            .await?;
        if response.status == 429 {
            return Err(SoundCloudError::RateLimited {
                retry_after_sec: response.retry_after_sec,
            });
        }
        if !(200..300).contains(&response.status) {
            return Err(oauth_error_from_response(&response));
        }
        parse_token_response(&response.body)
    }

    /// Refreshes tokens using a single-use refresh token. The response is
    /// parsed fully (`access_token`, `refresh_token`, `expires_in`, `scope`).
    pub async fn refresh_tokens(
        &self,
        credentials: &SoundCloudAppCredentials,
        refresh_token: &str,
    ) -> Result<OAuthTokens, SoundCloudError> {
        credentials.validate()?;
        let refresh_token = refresh_token.trim();
        if refresh_token.is_empty() {
            return Err(SoundCloudError::MissingRefreshToken);
        }
        let body = form_urlencode(&[
            ("grant_type", "refresh_token"),
            ("client_id", credentials.client_id.trim()),
            ("client_secret", credentials.client_secret.trim()),
            ("refresh_token", refresh_token),
        ]);
        let headers = vec![
            ("Accept".to_string(), "application/json".to_string()),
            (
                "Content-Type".to_string(),
                "application/x-www-form-urlencoded".to_string(),
            ),
        ];
        let response = self
            .client
            .post_form_raw(SOUNDCLOUD_TOKEN_URL, &headers, &body)
            .await?;
        if response.status == 429 {
            return Err(SoundCloudError::RateLimited {
                retry_after_sec: response.retry_after_sec,
            });
        }
        if !(200..300).contains(&response.status) {
            return Err(oauth_error_from_response(&response));
        }
        parse_token_response(&response.body)
    }

    /// Reads the minimal account identifier/name from `/me`. Returns only
    /// those fields; the rest of the profile is discarded.
    pub async fn fetch_account(
        &self,
        access_token: &str,
    ) -> Result<SoundCloudAccountInfo, SoundCloudError> {
        let token = access_token.trim();
        if token.is_empty() {
            return Err(SoundCloudError::AccessDenied);
        }
        let headers = vec![
            ("Accept".to_string(), "application/json".to_string()),
            ("Authorization".to_string(), format!("OAuth {token}")),
        ];
        let value = self.client.get_json(SOUNDCLOUD_ME_URL, &headers).await?;
        Ok(parse_account_info(&value))
    }

    /// Revokes the application's OAuth tokens for the current user via
    /// `POST /disconnect`. 400/401 are treated as "already invalid" so the
    /// caller can still clear the local session.
    pub async fn disconnect(
        &self,
        access_token: &str,
    ) -> Result<DisconnectOutcome, SoundCloudError> {
        let token = access_token.trim();
        if token.is_empty() {
            return Err(SoundCloudError::AccessDenied);
        }
        let headers = vec![
            ("Accept".to_string(), "application/json".to_string()),
            ("Authorization".to_string(), format!("OAuth {token}")),
        ];
        let response = self
            .client
            .post_empty_raw(SOUNDCLOUD_DISCONNECT_URL, &headers)
            .await?;
        match response.status {
            200 | 204 => Ok(DisconnectOutcome::Revoked),
            400 | 401 => Ok(DisconnectOutcome::AlreadyInvalid),
            429 => Err(SoundCloudError::RateLimited {
                retry_after_sec: response.retry_after_sec,
            }),
            status => Err(SoundCloudError::HttpStatus { status }),
        }
    }
}

#[async_trait]
impl SoundCloudTokenRefresher for SoundCloudOAuthClient {
    async fn refresh(
        &self,
        credentials: &SoundCloudAppCredentials,
        refresh_token: &str,
    ) -> Result<OAuthTokens, SoundCloudError> {
        SoundCloudOAuthClient::refresh_tokens(self, credentials, refresh_token).await
    }
}

/// Exchanges the grant and persists the session only after a successful token
/// exchange. On a storage failure any partial local session is cleared.
pub async fn complete_authorization(
    client: &SoundCloudOAuthClient,
    manager: &SoundCloudSessionManager,
    credentials: &SoundCloudAppCredentials,
    grant: OAuthGrant,
    now_unix: u64,
) -> Result<SoundCloudSession, SoundCloudError> {
    let tokens = client.exchange_code(credentials, grant).await?;
    let account = client
        .fetch_account(&tokens.access_token)
        .await
        .unwrap_or_default();
    let expires_at = tokens
        .expires_in
        .map(|seconds| now_unix.saturating_add(seconds));
    let mut session = SoundCloudSession::new(
        tokens.access_token,
        tokens.refresh_token,
        expires_at,
        tokens.token_type,
        account.account_id,
        now_unix,
    );
    if let Some(name) = account.account_name {
        session = session.with_account_name(name);
    }
    if let Some(scope) = tokens.scope.clone() {
        session = session.with_scope(scope);
    }
    let _guard = manager.lock_lifecycle().await;
    if let Err(error) = manager.save_session(&session) {
        // Do not leave a partially written session behind.
        let _ = manager.clear_session();
        return Err(error);
    }
    Ok(session)
}

/// Disconnect flow: calls `POST /disconnect` with the current access token and
/// clears only the local SoundCloud session after a successful (or already
/// invalid) response. KAY user data, VK data and local files are untouched.
pub async fn disconnect_and_clear(
    client: &SoundCloudOAuthClient,
    manager: &SoundCloudSessionManager,
) -> Result<(), SoundCloudError> {
    let _guard = manager.lock_lifecycle().await;
    let Some(session) = manager.load_session()? else {
        manager.clear_session()?;
        return Ok(());
    };
    match client.disconnect(&session.access_token).await {
        Ok(DisconnectOutcome::Revoked) | Ok(DisconnectOutcome::AlreadyInvalid) => {
            manager.clear_session()?;
            Ok(())
        }
        Err(error) => Err(error),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn percent_encoding_roundtrip() {
        let encoded = form_urlencode(&[
            ("redirect_uri", "http://127.0.0.1:8765/callback"),
            ("state", "a b+c"),
            ("code", "abc_-.~"),
        ]);
        assert!(encoded.contains("redirect_uri=http%3A%2F%2F127.0.0.1%3A8765%2Fcallback"));
        assert!(encoded.contains("state=a%20b%2Bc"));
        let pairs = parse_urlencoded_pairs(&encoded).unwrap();
        assert_eq!(pairs[0].1, "http://127.0.0.1:8765/callback");
        assert_eq!(pairs[1].1, "a b+c");
    }

    #[test]
    fn callback_params_reject_duplicates_and_bad_percent() {
        assert!(parse_callback_params("code=a&code=b&state=s", None).is_err());
        assert!(parse_callback_params("code=%ZZ&state=s", None).is_err());
        assert!(parse_callback_params("code=a&state=s", None).is_ok());
    }

    #[test]
    fn pkce_generation_and_debug_redaction() {
        let pkce = OAuthPkce::generate().unwrap();
        assert_eq!(pkce.code_verifier().len(), 43);
        assert_eq!(pkce.code_challenge().len(), 43);
        assert_eq!(pkce.state().len(), 43);
        assert_eq!(
            pkce.code_challenge(),
            compute_code_challenge(pkce.code_verifier())
        );
        let debug = format!("{pkce:?}");
        assert!(!debug.contains(pkce.code_verifier()));
        assert!(!debug.contains(pkce.state()));
        let other = OAuthPkce::generate().unwrap();
        assert_ne!(pkce.state(), other.state());
        assert_ne!(pkce.code_verifier(), other.code_verifier());
    }
}
