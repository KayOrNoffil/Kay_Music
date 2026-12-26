//! SoundCloud session storage abstraction (SC-02A).
//!
//! This module implements the local session layer only: token persistence,
//! app credential storage, expiry checks and safe diagnostics. OAuth 2.1/PKCE
//! network flow and refresh-token rotation are SC-02B/SC-02C deliverables.
//!
//! Secrets are stored in the Linux Secret Service via `secret-tool` in the
//! dedicated `service=kay-music provider=soundcloud` namespace. Access token
//! and refresh token use separate item names; no token is ever written to a
//! plaintext file, frontend, log or `Debug` output.

use std::fmt;
use std::io::Write;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

use async_trait::async_trait;
use serde::{Deserialize, Serialize};

use crate::soundcloud::error::SoundCloudError;
use crate::soundcloud::oauth::OAuthTokens;

/// Secret Service namespace reserved for SoundCloud.
pub const SOUNDCLOUD_KEYRING_SERVICE: &str = "kay-music";
pub const SOUNDCLOUD_KEYRING_PROVIDER: &str = "soundcloud";

/// Separate Secret Service item names. Access and refresh tokens are never
/// combined into one blob; metadata contains no secrets.
pub const KEYRING_ITEM_ACCESS_TOKEN: &str = "access_token";
pub const KEYRING_ITEM_REFRESH_TOKEN: &str = "refresh_token";
pub const KEYRING_ITEM_SESSION_META: &str = "session_meta";
pub const KEYRING_ITEM_APP_META: &str = "app_meta";
pub const KEYRING_ITEM_CLIENT_SECRET: &str = "client_secret";

const KEYRING_LABEL: &str = "KAY Music SoundCloud session";
const SESSION_META_SCHEMA_VERSION: u32 = 1;
const APP_META_SCHEMA_VERSION: u32 = 1;

/// Environment variables that can supply local app credentials without a
/// JSON config file or source-code embedding. They are read only on explicit
/// request and are never logged.
pub const ENV_CLIENT_ID: &str = "KAY_SOUNDCLOUD_CLIENT_ID";
pub const ENV_CLIENT_SECRET: &str = "KAY_SOUNDCLOUD_CLIENT_SECRET";
pub const ENV_REDIRECT_URI: &str = "KAY_SOUNDCLOUD_REDIRECT_URI";

fn now_unix() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_secs())
        .unwrap_or(0)
}

/// Persisted SoundCloud OAuth session. Contains only the minimal fields
/// required for API calls and token lifecycle; no profile data or tokens are
/// ever exposed through `Debug`.
#[derive(Clone, PartialEq, Eq)]
pub struct SoundCloudSession {
    pub access_token: String,
    pub refresh_token: Option<String>,
    /// Unix timestamp (seconds) when the access token expires. `None` means
    /// unknown expiry (treated as not expired while present).
    pub expires_at: Option<u64>,
    pub token_type: Option<String>,
    pub account_id: Option<String>,
    /// Optional display name (SoundCloud username) for UI only; no other
    /// profile data is persisted.
    pub account_name: Option<String>,
    /// OAuth scope returned by the token endpoint (if any).
    pub scope: Option<String>,
    /// Unix timestamp (seconds) when the session was stored/connected.
    pub connected_at: u64,
}

impl SoundCloudSession {
    #[allow(clippy::too_many_arguments)]
    pub fn new(
        access_token: impl Into<String>,
        refresh_token: Option<String>,
        expires_at: Option<u64>,
        token_type: Option<String>,
        account_id: Option<String>,
        connected_at: u64,
    ) -> Self {
        Self {
            access_token: access_token.into(),
            refresh_token,
            expires_at,
            token_type,
            account_id,
            account_name: None,
            scope: None,
            connected_at,
        }
    }

    pub fn with_scope(mut self, scope: impl Into<String>) -> Self {
        let scope = scope.into();
        let trimmed = scope.trim();
        self.scope = (!trimmed.is_empty()).then(|| trimmed.to_string());
        self
    }

    pub fn with_account_name(mut self, account_name: impl Into<String>) -> Self {
        let name = account_name.into();
        let trimmed = name.trim();
        self.account_name = (!trimmed.is_empty()).then(|| trimmed.to_string());
        self
    }

    pub(crate) fn validate(&self) -> Result<(), SoundCloudError> {
        if self.access_token.trim().is_empty() {
            return Err(SoundCloudError::InvalidSession);
        }
        Ok(())
    }

    pub fn is_expired_at(&self, now_unix: u64) -> bool {
        self.expires_at
            .map(|expires_at| expires_at <= now_unix)
            .unwrap_or(false)
    }

    pub fn has_refresh_token(&self) -> bool {
        self.refresh_token
            .as_deref()
            .map(str::trim)
            .filter(|token| !token.is_empty())
            .is_some()
    }

    pub fn expires_in_sec(&self, now_unix: u64) -> Option<u64> {
        self.expires_at
            .map(|expires_at| expires_at.saturating_sub(now_unix))
    }
}

impl fmt::Debug for SoundCloudSession {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("SoundCloudSession")
            .field("access_token", &"[redacted]")
            .field(
                "refresh_token",
                &self.refresh_token.as_ref().map(|_| "[redacted]"),
            )
            .field("expires_at", &self.expires_at)
            .field("token_type", &self.token_type)
            .field(
                "account_id",
                &self.account_id.as_ref().map(|_| "[present]"),
            )
            .field(
                "account_name",
                &self.account_name.as_ref().map(|_| "[present]"),
            )
            .field("scope", &self.scope)
            .field("connected_at", &self.connected_at)
            .finish()
    }
}

/// Safe projection of the session state for diagnostics/UI. Never contains
/// access or refresh tokens.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SoundCloudSessionStatus {
    pub present: bool,
    pub valid: bool,
    pub expired: bool,
    pub has_refresh_token: bool,
    pub expires_at: Option<u64>,
    pub expires_in_sec: Option<u64>,
    pub token_type: Option<String>,
    pub account_id: Option<String>,
    pub account_name: Option<String>,
    pub scope: Option<String>,
    pub reauth_required: bool,
    pub connected_at: Option<u64>,
}

impl SoundCloudSessionStatus {
    pub fn missing() -> Self {
        Self {
            present: false,
            valid: false,
            expired: false,
            has_refresh_token: false,
            expires_at: None,
            expires_in_sec: None,
            token_type: None,
            account_id: None,
            account_name: None,
            scope: None,
            reauth_required: false,
            connected_at: None,
        }
    }
}

/// SoundCloud application credentials (own registered SoundCloud app).
/// `client_secret` is stored separately in Secret Service or supplied through
/// local environment variables; it is never serialized or logged.
#[derive(Clone, PartialEq, Eq)]
pub struct SoundCloudAppCredentials {
    pub client_id: String,
    pub client_secret: String,
    pub redirect_uri: Option<String>,
}

impl SoundCloudAppCredentials {
    pub fn new(
        client_id: impl Into<String>,
        client_secret: impl Into<String>,
        redirect_uri: Option<String>,
    ) -> Result<Self, SoundCloudError> {
        let credentials = Self {
            client_id: client_id.into(),
            client_secret: client_secret.into(),
            redirect_uri: redirect_uri
                .map(|uri| uri.trim().to_string())
                .filter(|uri| !uri.is_empty()),
        };
        credentials.validate()?;
        Ok(credentials)
    }

    /// Reads optional local credentials from environment variables
    /// (`KAY_SOUNDCLOUD_CLIENT_ID`, `KAY_SOUNDCLOUD_CLIENT_SECRET`,
    /// `KAY_SOUNDCLOUD_REDIRECT_URI`). No file or JSON config is used and
    /// values are never logged. Returns `None` if either required variable is
    /// missing or empty.
    pub fn from_env() -> Result<Option<Self>, SoundCloudError> {
        let client_id = std::env::var(ENV_CLIENT_ID).ok();
        let client_secret = std::env::var(ENV_CLIENT_SECRET).ok();
        let redirect_uri = std::env::var(ENV_REDIRECT_URI).ok();
        Self::from_parts(client_id, client_secret, redirect_uri)
    }

    fn from_parts(
        client_id: Option<String>,
        client_secret: Option<String>,
        redirect_uri: Option<String>,
    ) -> Result<Option<Self>, SoundCloudError> {
        let client_id = client_id
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty());
        let client_secret = client_secret
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty());
        match (client_id, client_secret) {
            (Some(client_id), Some(client_secret)) => {
                Ok(Some(Self::new(client_id, client_secret, redirect_uri)?))
            }
            _ => Ok(None),
        }
    }

    pub(crate) fn validate(&self) -> Result<(), SoundCloudError> {
        if self.client_id.trim().is_empty() || self.client_secret.trim().is_empty() {
            return Err(SoundCloudError::InvalidCredentials);
        }
        Ok(())
    }

    pub fn has_client_secret(&self) -> bool {
        !self.client_secret.trim().is_empty()
    }
}

impl fmt::Debug for SoundCloudAppCredentials {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("SoundCloudAppCredentials")
            .field("client_id", &"[redacted]")
            .field("client_secret", &"[redacted]")
            .field("redirect_uri", &self.redirect_uri)
            .finish()
    }
}

#[derive(Debug, Serialize, Deserialize)]
struct SoundCloudSessionMeta {
    #[serde(default = "default_session_schema_version")]
    schema_version: u32,
    #[serde(default)]
    expires_at: Option<u64>,
    #[serde(default)]
    token_type: Option<String>,
    #[serde(default)]
    account_id: Option<String>,
    #[serde(default)]
    account_name: Option<String>,
    #[serde(default)]
    scope: Option<String>,
    #[serde(default)]
    connected_at: u64,
}

fn default_session_schema_version() -> u32 {
    SESSION_META_SCHEMA_VERSION
}

impl Default for SoundCloudSessionMeta {
    fn default() -> Self {
        Self {
            schema_version: SESSION_META_SCHEMA_VERSION,
            expires_at: None,
            token_type: None,
            account_id: None,
            account_name: None,
            scope: None,
            connected_at: 0,
        }
    }
}

#[derive(Debug, Serialize, Deserialize)]
struct SoundCloudAppMeta {
    #[serde(default = "default_app_schema_version")]
    schema_version: u32,
    #[serde(default)]
    client_id: String,
    #[serde(default)]
    redirect_uri: Option<String>,
}

fn default_app_schema_version() -> u32 {
    APP_META_SCHEMA_VERSION
}

fn decode_session_meta(raw: &str) -> Result<SoundCloudSessionMeta, SoundCloudError> {
    let meta: SoundCloudSessionMeta =
        serde_json::from_str(raw).map_err(|_| SoundCloudError::UnexpectedResponse)?;
    if meta.schema_version != SESSION_META_SCHEMA_VERSION {
        return Err(SoundCloudError::UnexpectedResponse);
    }
    Ok(meta)
}

fn encode_session_meta(session: &SoundCloudSession) -> Result<String, SoundCloudError> {
    let meta = SoundCloudSessionMeta {
        schema_version: SESSION_META_SCHEMA_VERSION,
        expires_at: session.expires_at,
        token_type: session.token_type.clone(),
        account_id: session.account_id.clone(),
        account_name: session.account_name.clone(),
        scope: session.scope.clone(),
        connected_at: session.connected_at,
    };
    serde_json::to_string(&meta).map_err(|_| SoundCloudError::UnexpectedResponse)
}

fn decode_app_meta(raw: &str) -> Result<SoundCloudAppMeta, SoundCloudError> {
    let meta: SoundCloudAppMeta =
        serde_json::from_str(raw).map_err(|_| SoundCloudError::UnexpectedResponse)?;
    if meta.schema_version != APP_META_SCHEMA_VERSION {
        return Err(SoundCloudError::UnexpectedResponse);
    }
    Ok(meta)
}

fn encode_app_meta(credentials: &SoundCloudAppCredentials) -> Result<String, SoundCloudError> {
    let meta = SoundCloudAppMeta {
        schema_version: APP_META_SCHEMA_VERSION,
        client_id: credentials.client_id.trim().to_string(),
        redirect_uri: credentials.redirect_uri.clone(),
    };
    serde_json::to_string(&meta).map_err(|_| SoundCloudError::UnexpectedResponse)
}

fn normalize_optional_token(token: Option<&String>) -> Option<String> {
    token
        .map(|value| value.trim())
        .filter(|value| !value.is_empty())
        .map(str::to_string)
}

/// Storage boundary used by `SoundCloudSessionManager`. Production uses
/// `SecretServiceSoundCloudStore`; tests use an in-memory mock.
pub trait SoundCloudSessionStore: Send + Sync {
    fn load_session(&self) -> Result<Option<SoundCloudSession>, SoundCloudError>;
    fn save_session(&self, session: &SoundCloudSession) -> Result<(), SoundCloudError>;
    fn clear_session(&self) -> Result<(), SoundCloudError>;
    fn load_app_credentials(
        &self,
    ) -> Result<Option<SoundCloudAppCredentials>, SoundCloudError>;
    fn save_app_credentials(
        &self,
        credentials: &SoundCloudAppCredentials,
    ) -> Result<(), SoundCloudError>;
    fn clear_app_credentials(&self) -> Result<(), SoundCloudError>;
}

/// Production Secret Service store backed by the system `secret-tool` binary.
/// Tokens are stored in separate items; secrets never appear in command-line
/// arguments (values are written over stdin).
#[derive(Clone)]
pub struct SecretServiceSoundCloudStore {
    service: String,
    provider: String,
}

impl SoundCloudSecretStore for SecretServiceSoundCloudStore {}

impl fmt::Debug for SecretServiceSoundCloudStore {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("SecretServiceSoundCloudStore")
            .field("service", &self.service)
            .field("provider", &self.provider)
            .finish()
    }
}

impl SecretServiceSoundCloudStore {
    pub fn production() -> Self {
        Self::new(SOUNDCLOUD_KEYRING_SERVICE, SOUNDCLOUD_KEYRING_PROVIDER)
    }

    pub fn new(service: impl Into<String>, provider: impl Into<String>) -> Self {
        Self {
            service: service.into(),
            provider: provider.into(),
        }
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

    fn lookup(&self, item: &str) -> Result<Option<String>, SoundCloudError> {
        let output = Command::new("secret-tool")
            .arg("lookup")
            .args(self.attrs(item))
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .output()
            .map_err(|_| SoundCloudError::KeyringUnavailable)?;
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
            Err(SoundCloudError::KeyringLookupFailed)
        }
    }

    fn store_secret(&self, item: &str, value: &str) -> Result<(), SoundCloudError> {
        let mut child = Command::new("secret-tool")
            .arg("store")
            .arg(format!("--label={KEYRING_LABEL}"))
            .args(self.attrs(item))
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|_| SoundCloudError::KeyringUnavailable)?;
        if let Some(mut stdin) = child.stdin.take() {
            stdin
                .write_all(value.as_bytes())
                .map_err(|_| SoundCloudError::KeyringWriteFailed)?;
        }
        let status = child.wait().map_err(|_| SoundCloudError::KeyringWriteFailed)?;
        if !status.success() {
            return Err(SoundCloudError::KeyringWriteFailed);
        }
        Ok(())
    }

    fn clear_item(&self, item: &str) -> Result<(), SoundCloudError> {
        let status = Command::new("secret-tool")
            .arg("clear")
            .args(self.attrs(item))
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map_err(|_| SoundCloudError::KeyringUnavailable)?;
        if status.success() || status.code() == Some(1) {
            Ok(())
        } else {
            Err(SoundCloudError::KeyringClearFailed)
        }
    }

    fn restore_item(&self, item: &str, previous: Option<&str>) {
        match previous {
            Some(value) => {
                let _ = self.store_secret(item, value);
            }
            None => {
                let _ = self.clear_item(item);
            }
        }
    }

    fn clear_items(&self, items: &[&str]) -> Result<(), SoundCloudError> {
        let mut first_error = None;
        for item in items {
            if let Err(error) = self.clear_item(item) {
                if first_error.is_none() {
                    first_error = Some(error);
                }
            }
        }
        match first_error {
            Some(error) => Err(error),
            None => Ok(()),
        }
    }
}

/// Marker trait kept for clarity/documentation; production implementations of
/// `SoundCloudSessionStore` use the Secret Service.
pub trait SoundCloudSecretStore: SoundCloudSessionStore {}

impl SoundCloudSessionStore for SecretServiceSoundCloudStore {
    fn load_session(&self) -> Result<Option<SoundCloudSession>, SoundCloudError> {
        let Some(access_token) = self.lookup(KEYRING_ITEM_ACCESS_TOKEN)? else {
            return Ok(None);
        };
        let access_token = access_token.trim().to_string();
        if access_token.is_empty() {
            return Ok(None);
        }
        let refresh_token = self.lookup(KEYRING_ITEM_REFRESH_TOKEN)?;
        let meta = match self.lookup(KEYRING_ITEM_SESSION_META)? {
            Some(raw) => decode_session_meta(&raw)?,
            None => SoundCloudSessionMeta::default(),
        };
        Ok(Some(SoundCloudSession {
            access_token,
            refresh_token: normalize_optional_token(refresh_token.as_ref()),
            expires_at: meta.expires_at,
            token_type: meta.token_type,
            account_id: meta.account_id,
            account_name: meta.account_name,
            scope: meta.scope,
            connected_at: meta.connected_at,
        }))
    }

    fn save_session(&self, session: &SoundCloudSession) -> Result<(), SoundCloudError> {
        session.validate()?;
        let access_token = session.access_token.trim();
        // Snapshot all three session items before writing so a partial
        // failure can restore the previous pair (best-effort cross-item
        // atomicity; Secret Service has no multi-item transaction).
        let previous_access = self.lookup(KEYRING_ITEM_ACCESS_TOKEN)?;
        let previous_refresh = self.lookup(KEYRING_ITEM_REFRESH_TOKEN)?;
        let previous_meta = self.lookup(KEYRING_ITEM_SESSION_META)?;
        let result = (|| -> Result<(), SoundCloudError> {
            self.store_secret(KEYRING_ITEM_ACCESS_TOKEN, access_token)?;
            match normalize_optional_token(session.refresh_token.as_ref()) {
                Some(refresh_token) => {
                    self.store_secret(KEYRING_ITEM_REFRESH_TOKEN, &refresh_token)?;
                }
                None => {
                    // Missing refresh token is a valid session state; ensure a
                    // previously stored value is not resurrected.
                    self.clear_item(KEYRING_ITEM_REFRESH_TOKEN)?;
                }
            }
            let meta = encode_session_meta(session)?;
            self.store_secret(KEYRING_ITEM_SESSION_META, &meta)?;
            Ok(())
        })();
        if result.is_err() {
            self.restore_item(KEYRING_ITEM_ACCESS_TOKEN, previous_access.as_deref());
            self.restore_item(KEYRING_ITEM_REFRESH_TOKEN, previous_refresh.as_deref());
            self.restore_item(KEYRING_ITEM_SESSION_META, previous_meta.as_deref());
        }
        result
    }

    fn clear_session(&self) -> Result<(), SoundCloudError> {
        self.clear_items(&[
            KEYRING_ITEM_ACCESS_TOKEN,
            KEYRING_ITEM_REFRESH_TOKEN,
            KEYRING_ITEM_SESSION_META,
        ])
    }

    fn load_app_credentials(
        &self,
    ) -> Result<Option<SoundCloudAppCredentials>, SoundCloudError> {
        let Some(meta_raw) = self.lookup(KEYRING_ITEM_APP_META)? else {
            return Ok(None);
        };
        let meta = decode_app_meta(&meta_raw)?;
        let Some(client_secret) = self.lookup(KEYRING_ITEM_CLIENT_SECRET)? else {
            return Ok(None);
        };
        let client_secret = client_secret.trim().to_string();
        if meta.client_id.trim().is_empty() || client_secret.is_empty() {
            return Ok(None);
        }
        Ok(Some(SoundCloudAppCredentials {
            client_id: meta.client_id.trim().to_string(),
            client_secret,
            redirect_uri: meta.redirect_uri,
        }))
    }

    fn save_app_credentials(
        &self,
        credentials: &SoundCloudAppCredentials,
    ) -> Result<(), SoundCloudError> {
        credentials.validate()?;
        let meta = encode_app_meta(credentials)?;
        self.store_secret(KEYRING_ITEM_APP_META, &meta)?;
        if self
            .store_secret(KEYRING_ITEM_CLIENT_SECRET, credentials.client_secret.trim())
            .is_err()
        {
            // Avoid leaving an app meta record without its secret.
            let _ = self.clear_item(KEYRING_ITEM_APP_META);
            return Err(SoundCloudError::KeyringWriteFailed);
        }
        Ok(())
    }

    fn clear_app_credentials(&self) -> Result<(), SoundCloudError> {
        self.clear_items(&[KEYRING_ITEM_CLIENT_SECRET, KEYRING_ITEM_APP_META])
    }
}

/// Failure modes for the in-memory test store.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MemoryStoreFailure {
    Unavailable,
    Lookup,
    Write,
    Clear,
}

/// In-memory mock store for tests. Not used by production runtime; no real
/// Secret Service or user data is touched.
#[derive(Default)]
pub struct MemorySoundCloudStore {
    session: Mutex<Option<SoundCloudSession>>,
    app: Mutex<Option<SoundCloudAppCredentials>>,
    failure: Mutex<Option<MemoryStoreFailure>>,
}

impl fmt::Debug for MemorySoundCloudStore {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("MemorySoundCloudStore")
            .field("session_present", &self.session.lock().unwrap().is_some())
            .field("app_present", &self.app.lock().unwrap().is_some())
            .field(
                "failure",
                &self.failure.lock().unwrap().unwrap_or(MemoryStoreFailure::Unavailable),
            )
            .finish()
    }
}

impl MemorySoundCloudStore {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn set_failure(&self, failure: Option<MemoryStoreFailure>) {
        *self
            .failure
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = failure;
    }

    fn fail_for(&self, kind: MemoryStoreFailure) -> Result<(), SoundCloudError> {
        let failure = *self
            .failure
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        match failure {
            Some(MemoryStoreFailure::Unavailable) => Err(SoundCloudError::KeyringUnavailable),
            Some(other) if other == kind => Err(match kind {
                MemoryStoreFailure::Unavailable => SoundCloudError::KeyringUnavailable,
                MemoryStoreFailure::Lookup => SoundCloudError::KeyringLookupFailed,
                MemoryStoreFailure::Write => SoundCloudError::KeyringWriteFailed,
                MemoryStoreFailure::Clear => SoundCloudError::KeyringClearFailed,
            }),
            _ => Ok(()),
        }
    }
}

impl SoundCloudSessionStore for MemorySoundCloudStore {
    fn load_session(&self) -> Result<Option<SoundCloudSession>, SoundCloudError> {
        self.fail_for(MemoryStoreFailure::Lookup)?;
        Ok(self
            .session
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone())
    }

    fn save_session(&self, session: &SoundCloudSession) -> Result<(), SoundCloudError> {
        self.fail_for(MemoryStoreFailure::Write)?;
        session.validate()?;
        let normalized = SoundCloudSession {
            access_token: session.access_token.trim().to_string(),
            refresh_token: normalize_optional_token(session.refresh_token.as_ref()),
            expires_at: session.expires_at,
            token_type: session.token_type.clone(),
            account_id: session.account_id.clone(),
            account_name: session.account_name.clone(),
            scope: session.scope.clone(),
            connected_at: session.connected_at,
        };
        *self
            .session
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(normalized);
        Ok(())
    }

    fn clear_session(&self) -> Result<(), SoundCloudError> {
        self.fail_for(MemoryStoreFailure::Clear)?;
        *self
            .session
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = None;
        Ok(())
    }

    fn load_app_credentials(
        &self,
    ) -> Result<Option<SoundCloudAppCredentials>, SoundCloudError> {
        self.fail_for(MemoryStoreFailure::Lookup)?;
        Ok(self
            .app
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone())
    }

    fn save_app_credentials(
        &self,
        credentials: &SoundCloudAppCredentials,
    ) -> Result<(), SoundCloudError> {
        self.fail_for(MemoryStoreFailure::Write)?;
        credentials.validate()?;
        *self
            .app
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(SoundCloudAppCredentials {
            client_id: credentials.client_id.trim().to_string(),
            client_secret: credentials.client_secret.trim().to_string(),
            redirect_uri: credentials
                .redirect_uri
                .as_deref()
                .map(str::trim)
                .filter(|uri| !uri.is_empty())
                .map(str::to_string),
        });
        Ok(())
    }

    fn clear_app_credentials(&self) -> Result<(), SoundCloudError> {
        self.fail_for(MemoryStoreFailure::Clear)?;
        *self
            .app
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = None;
        Ok(())
    }
}

/// Refresh access tokens this many seconds before `expires_at`.
pub const REFRESH_SKEW_SECS: u64 = 300;

/// Minimal token refresh boundary used by `SoundCloudSessionManager`.
/// `SoundCloudOAuthClient` implements it in `oauth.rs`; tests can inject a
/// mock without touching HTTP or Secret Service.
#[async_trait]
pub trait SoundCloudTokenRefresher: Send + Sync {
    async fn refresh(
        &self,
        credentials: &SoundCloudAppCredentials,
        refresh_token: &str,
    ) -> Result<OAuthTokens, SoundCloudError>;
}

/// Local SoundCloud session manager with token lifecycle (SC-02C):
/// storage, automatic refresh near expiry, forced refresh after 401,
/// single-flight refresh, refresh-token rotation and reauth marking.
pub struct SoundCloudSessionManager {
    store: Arc<dyn SoundCloudSessionStore>,
    refresher: Option<Arc<dyn SoundCloudTokenRefresher>>,
    refresh_gate: tokio::sync::Mutex<()>,
    reauth_required: AtomicBool,
    generation: AtomicU64,
}

impl fmt::Debug for SoundCloudSessionManager {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("SoundCloudSessionManager")
            .field("store", &"[redacted]")
            .field("refresher_configured", &self.refresher.is_some())
            .field("reauth_required", &self.reauth_required())
            .finish()
    }
}

impl SoundCloudSessionManager {
    pub fn new(store: Arc<dyn SoundCloudSessionStore>) -> Self {
        Self {
            store,
            refresher: None,
            refresh_gate: tokio::sync::Mutex::new(()),
            reauth_required: AtomicBool::new(false),
            generation: AtomicU64::new(0),
        }
    }

    pub fn with_refresher(
        store: Arc<dyn SoundCloudSessionStore>,
        refresher: Arc<dyn SoundCloudTokenRefresher>,
    ) -> Self {
        Self {
            store,
            refresher: Some(refresher),
            refresh_gate: tokio::sync::Mutex::new(()),
            reauth_required: AtomicBool::new(false),
            generation: AtomicU64::new(0),
        }
    }

    /// Production manager backed by the system Secret Service (without a
    /// refresher; SC-02A-compatible).
    pub fn from_secret_service() -> Self {
        Self::new(Arc::new(SecretServiceSoundCloudStore::production()))
    }

    /// Production manager with refresh support.
    pub fn from_secret_service_with_refresher(refresher: Arc<dyn SoundCloudTokenRefresher>) -> Self {
        Self::with_refresher(Arc::new(SecretServiceSoundCloudStore::production()), refresher)
    }

    /// Serializes token lifecycle operations (refresh, disconnect, new auth).
    pub(crate) async fn lock_lifecycle(&self) -> tokio::sync::MutexGuard<'_, ()> {
        self.refresh_gate.lock().await
    }

    pub fn save_session(&self, session: &SoundCloudSession) -> Result<(), SoundCloudError> {
        self.store.save_session(session)?;
        self.generation.fetch_add(1, Ordering::SeqCst);
        self.reauth_required.store(false, Ordering::SeqCst);
        Ok(())
    }

    /// Explicit update entry point for token lifecycle (rotation, expiry).
    pub fn update_session(&self, session: &SoundCloudSession) -> Result<(), SoundCloudError> {
        self.save_session(session)
    }

    pub fn load_session(&self) -> Result<Option<SoundCloudSession>, SoundCloudError> {
        self.store.load_session()
    }

    pub fn clear_session(&self) -> Result<(), SoundCloudError> {
        self.store.clear_session()?;
        self.generation.fetch_add(1, Ordering::SeqCst);
        self.reauth_required.store(false, Ordering::SeqCst);
        Ok(())
    }

    pub fn has_session(&self) -> Result<bool, SoundCloudError> {
        Ok(self.load_session()?.is_some())
    }

    pub fn has_refresh_token(&self) -> Result<bool, SoundCloudError> {
        Ok(self
            .load_session()?
            .map(|session| session.has_refresh_token())
            .unwrap_or(false))
    }

    pub fn reauth_required(&self) -> bool {
        self.reauth_required.load(Ordering::SeqCst)
    }

    pub fn session_status_at(
        &self,
        now_unix: u64,
    ) -> Result<SoundCloudSessionStatus, SoundCloudError> {
        let reauth_required = self.reauth_required();
        let Some(session) = self.load_session()? else {
            let mut missing = SoundCloudSessionStatus::missing();
            missing.reauth_required = reauth_required;
            return Ok(missing);
        };
        let expired = session.is_expired_at(now_unix);
        Ok(SoundCloudSessionStatus {
            present: true,
            valid: !expired && !reauth_required,
            expired,
            has_refresh_token: session.has_refresh_token(),
            expires_at: session.expires_at,
            expires_in_sec: session.expires_in_sec(now_unix),
            token_type: session.token_type.clone(),
            account_id: session.account_id.clone(),
            account_name: session.account_name.clone(),
            scope: session.scope.clone(),
            reauth_required,
            connected_at: Some(session.connected_at),
        })
    }

    pub fn session_status(&self) -> Result<SoundCloudSessionStatus, SoundCloudError> {
        self.session_status_at(now_unix())
    }

    pub fn is_valid_at(&self, now_unix: u64) -> Result<bool, SoundCloudError> {
        let status = self.session_status_at(now_unix)?;
        Ok(status.present && status.valid)
    }

    pub fn is_valid(&self) -> Result<bool, SoundCloudError> {
        self.is_valid_at(now_unix())
    }

    /// Synchronous accessor without refresh (used by SC-02A tests and
    /// diagnostics). Expired sessions return `SessionExpired`.
    pub fn access_token_at(&self, now_unix: u64) -> Result<String, SoundCloudError> {
        if self.reauth_required() {
            return Err(SoundCloudError::SessionExpired);
        }
        let Some(session) = self.load_session()? else {
            return Err(SoundCloudError::NotConnected);
        };
        if session.is_expired_at(now_unix) {
            return Err(SoundCloudError::SessionExpired);
        }
        Ok(session.access_token)
    }

    fn should_refresh_at(&self, session: &SoundCloudSession, now_unix: u64) -> bool {
        session
            .expires_at
            .map(|expires_at| now_unix.saturating_add(REFRESH_SKEW_SECS) >= expires_at)
            .unwrap_or(false)
    }

    /// Returns a valid access token, automatically refreshing it when it is
    /// expired or inside the refresh skew window. Concurrent callers are
    /// serialized and share one refresh result.
    pub async fn current_access_token(&self) -> Result<String, SoundCloudError> {
        if self.reauth_required() {
            return Err(SoundCloudError::SessionExpired);
        }
        let Some(session) = self.load_session()? else {
            return Err(SoundCloudError::NotConnected);
        };
        let now = now_unix();
        let expired = session.is_expired_at(now);
        if expired || self.should_refresh_at(&session, now) {
            if self.refresher.is_some() && session.has_refresh_token() {
                return self.refresh_session(None, now).await;
            }
            if expired {
                return Err(if session.has_refresh_token() {
                    SoundCloudError::SessionExpired
                } else {
                    SoundCloudError::MissingRefreshToken
                });
            }
        }
        Ok(session.access_token)
    }

    /// Forced refresh after a 401: if another request already replaced the
    /// failed token, return the newer token without another network refresh.
    pub async fn force_refresh_access_token(
        &self,
        failed_access_token: &str,
    ) -> Result<String, SoundCloudError> {
        self.force_refresh_inner(failed_access_token).await
    }

    async fn force_refresh_inner(
        &self,
        failed_access_token: &str,
    ) -> Result<String, SoundCloudError> {
        if self.reauth_required() {
            return Err(SoundCloudError::SessionExpired);
        }
        self.refresh_session(Some(failed_access_token), now_unix()).await
    }

    /// Explicit forced refresh (used by tests/diagnostics).
    pub async fn refresh_now(&self) -> Result<String, SoundCloudError> {
        if self.reauth_required() {
            return Err(SoundCloudError::SessionExpired);
        }
        let Some(session) = self.load_session()? else {
            return Err(SoundCloudError::NotConnected);
        };
        self.refresh_session(Some(&session.access_token), now_unix()).await
    }

    fn return_after_external_change(&self, now_unix: u64) -> Result<String, SoundCloudError> {
        if self.reauth_required() {
            return Err(SoundCloudError::SessionExpired);
        }
        match self.load_session()? {
            Some(current) if !current.is_expired_at(now_unix) => Ok(current.access_token),
            Some(_) => Err(SoundCloudError::SessionExpired),
            None => Err(SoundCloudError::NotConnected),
        }
    }

    async fn refresh_session(
        &self,
        failed_access_token: Option<&str>,
        now_unix: u64,
    ) -> Result<String, SoundCloudError> {
        let _guard = self.refresh_gate.lock().await;
        if self.reauth_required() {
            return Err(SoundCloudError::SessionExpired);
        }
        let Some(session) = self.load_session()? else {
            return Err(SoundCloudError::NotConnected);
        };
        if let Some(failed) = failed_access_token {
            if session.access_token != failed && !session.is_expired_at(now_unix) {
                return Ok(session.access_token);
            }
        } else if !session.is_expired_at(now_unix) && !self.should_refresh_at(&session, now_unix) {
            return Ok(session.access_token);
        }

        let refresh_token = match session
            .refresh_token
            .as_deref()
            .map(str::trim)
            .filter(|token| !token.is_empty())
        {
            Some(token) => token.to_string(),
            None => {
                if failed_access_token.is_none() && !session.is_expired_at(now_unix) {
                    return Ok(session.access_token);
                }
                return Err(SoundCloudError::MissingRefreshToken);
            }
        };
        let Some(refresher) = self.refresher.clone() else {
            if failed_access_token.is_none() && !session.is_expired_at(now_unix) {
                return Ok(session.access_token);
            }
            return Err(SoundCloudError::SessionExpired);
        };
        let credentials = match self.store.load_app_credentials()? {
            Some(credentials) => credentials,
            None => SoundCloudAppCredentials::from_env()?.ok_or(SoundCloudError::NotConfigured)?,
        };

        let generation_before = self.generation.load(Ordering::SeqCst);
        let result = refresher.refresh(&credentials, &refresh_token).await;
        if self.generation.load(Ordering::SeqCst) != generation_before {
            return self.return_after_external_change(now_unix);
        }
        match result {
            Ok(tokens) => {
                let new_session = SoundCloudSession {
                    access_token: tokens.access_token,
                    refresh_token: tokens.refresh_token.or(session.refresh_token.clone()),
                    expires_at: tokens.expires_in.map(|seconds| now_unix.saturating_add(seconds)),
                    token_type: tokens.token_type.or(session.token_type.clone()),
                    account_id: session.account_id.clone(),
                    account_name: session.account_name.clone(),
                    scope: tokens.scope.or(session.scope.clone()),
                    connected_at: session.connected_at,
                };
                if self.generation.load(Ordering::SeqCst) != generation_before {
                    return self.return_after_external_change(now_unix);
                }
                match self.store.save_session(&new_session) {
                    Ok(()) => {
                        self.generation.fetch_add(1, Ordering::SeqCst);
                        self.reauth_required.store(false, Ordering::SeqCst);
                        Ok(new_session.access_token)
                    }
                    Err(error) => {
                        // Preserve the previous session if the rotated one
                        // could not be stored; never report success.
                        let _ = self.store.save_session(&session);
                        Err(error)
                    }
                }
            }
            Err(SoundCloudError::InvalidGrant) => {
                self.reauth_required.store(true, Ordering::SeqCst);
                let _ = self.store.clear_session();
                self.generation.fetch_add(1, Ordering::SeqCst);
                Err(SoundCloudError::SessionExpired)
            }
            Err(error) => Err(error),
        }
    }

    pub fn app_credentials(
        &self,
    ) -> Result<Option<SoundCloudAppCredentials>, SoundCloudError> {
        self.store.load_app_credentials()
    }

    pub fn save_app_credentials(
        &self,
        credentials: &SoundCloudAppCredentials,
    ) -> Result<(), SoundCloudError> {
        self.store.save_app_credentials(credentials)
    }

    pub fn clear_app_credentials(&self) -> Result<(), SoundCloudError> {
        self.store.clear_app_credentials()
    }

    pub fn app_configured(&self) -> Result<bool, SoundCloudError> {
        Ok(self.app_credentials()?.is_some())
    }
}

#[async_trait]
impl SoundCloudSessionProvider for SoundCloudSessionManager {
    async fn access_token(&self) -> Result<String, SoundCloudError> {
        self.current_access_token().await
    }

    async fn force_refresh_access_token(
        &self,
        failed_access_token: &str,
    ) -> Result<String, SoundCloudError> {
        self.force_refresh_inner(failed_access_token).await
    }

    fn is_configured(&self) -> bool {
        self.app_configured().unwrap_or(false)
    }

    fn is_connected(&self) -> bool {
        !self.reauth_required() && self.has_session().unwrap_or(false)
    }
}

/// Session provider boundary consumed by `OfficialApi`. SC-02A adds the
/// production `SoundCloudSessionManager`; `NoSession` remains for tests and
/// the unconfigured runtime until SC-02B wires OAuth.
#[async_trait]
pub trait SoundCloudSessionProvider: Send + Sync {
    /// Returns a valid OAuth access token or a safe error.
    async fn access_token(&self) -> Result<String, SoundCloudError>;

    /// Force a token refresh after a 401. Default providers cannot refresh.
    async fn force_refresh_access_token(
        &self,
        _failed_access_token: &str,
    ) -> Result<String, SoundCloudError> {
        Err(SoundCloudError::AuthorizationFailed)
    }

    /// True when app credentials/session are configured.
    fn is_configured(&self) -> bool {
        false
    }

    /// True when a user account session is present.
    fn is_connected(&self) -> bool {
        false
    }
}

/// Production placeholder used when no SoundCloud session is configured.
/// It performs no network calls, reads no files and never fabricates a token.
#[derive(Debug, Default, Clone, Copy)]
pub struct NoSession;

#[async_trait]
impl SoundCloudSessionProvider for NoSession {
    async fn access_token(&self) -> Result<String, SoundCloudError> {
        Err(SoundCloudError::NotConfigured)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn no_session_is_not_configured_and_has_no_token() {
        let session = NoSession;
        assert!(!session.is_configured());
        assert!(!session.is_connected());
        assert_eq!(
            session.access_token().await,
            Err(SoundCloudError::NotConfigured)
        );
        assert!(!format!("{session:?}").contains("token"));
    }

    #[test]
    fn secret_service_attrs_use_dedicated_soundcloud_namespace() {
        let store = SecretServiceSoundCloudStore::production();
        let attrs = store.attrs(KEYRING_ITEM_ACCESS_TOKEN);
        assert_eq!(
            attrs,
            vec![
                "service".to_string(),
                "kay-music".to_string(),
                "provider".to_string(),
                "soundcloud".to_string(),
                "item".to_string(),
                "access_token".to_string(),
            ]
        );
        assert_ne!(KEYRING_ITEM_ACCESS_TOKEN, KEYRING_ITEM_REFRESH_TOKEN);
        assert_ne!(KEYRING_ITEM_SESSION_META, KEYRING_ITEM_CLIENT_SECRET);
    }

    #[test]
    fn session_meta_roundtrip_and_version_validation() {
        let session = SoundCloudSession::new(
            "access-secret",
            Some("refresh-secret".to_string()),
            Some(1_800_000_000),
            Some("Bearer".to_string()),
            Some("user-1".to_string()),
            1_700_000_000,
        );
        let encoded = encode_session_meta(&session).unwrap();
        assert!(!encoded.contains("access-secret"));
        assert!(!encoded.contains("refresh-secret"));
        let decoded = decode_session_meta(&encoded).unwrap();
        assert_eq!(decoded.expires_at, Some(1_800_000_000));
        assert_eq!(decoded.account_id.as_deref(), Some("user-1"));
        assert_eq!(decoded.connected_at, 1_700_000_000);

        let bad_version = r#"{"schema_version":99,"expires_at":null}"#;
        assert_eq!(
            decode_session_meta(bad_version).err(),
            Some(SoundCloudError::UnexpectedResponse)
        );
        assert_eq!(
            decode_session_meta("not json").err(),
            Some(SoundCloudError::UnexpectedResponse)
        );
    }

    #[test]
    fn app_meta_never_contains_client_secret() {
        let credentials = SoundCloudAppCredentials::new(
            "client-id-value",
            "client-secret-value",
            Some("http://127.0.0.1:8765/callback".to_string()),
        )
        .unwrap();
        let encoded = encode_app_meta(&credentials).unwrap();
        assert!(!encoded.contains("client-secret-value"));
        assert!(encoded.contains("client-id-value"));
        assert!(!format!("{credentials:?}").contains("client-secret-value"));
        assert!(!format!("{credentials:?}").contains("client-id-value"));
        let decoded = decode_app_meta(&encoded).unwrap();
        assert_eq!(decoded.client_id, "client-id-value");
    }

    #[test]
    fn env_parts_require_both_id_and_secret() {
        assert_eq!(
            SoundCloudAppCredentials::from_parts(None, None, None).unwrap(),
            None
        );
        assert_eq!(
            SoundCloudAppCredentials::from_parts(
                Some("id".to_string()),
                Some("   ".to_string()),
                None
            )
            .unwrap(),
            None
        );
        let credentials = SoundCloudAppCredentials::from_parts(
            Some(" id ".to_string()),
            Some(" secret ".to_string()),
            Some(" http://127.0.0.1:8765/callback ".to_string()),
        )
        .unwrap()
        .expect("complete credentials");
        assert_eq!(credentials.client_id, "id");
        assert_eq!(credentials.client_secret, "secret");
        assert_eq!(
            credentials.redirect_uri.as_deref(),
            Some("http://127.0.0.1:8765/callback")
        );
        assert_eq!(
            SoundCloudAppCredentials::from_parts(
                Some("id".to_string()),
                None,
                None
            )
            .unwrap(),
            None
        );
    }
}
