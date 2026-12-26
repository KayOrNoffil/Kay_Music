//! Secure SoundCloud WebView session storage.
//!
//! Only the `oauth_token` cookie is extracted from an ephemeral Tauri WebView
//! and persisted in the system Secret Service. No cookies are written to JSON,
//! plain files, frontend state or logs. The web client id is fetched from
//! SoundCloud's public page hydration at runtime and cached in memory only.

use std::io::Write;
use std::process::{Command, Stdio};
use std::sync::RwLock;
use std::time::{Duration, Instant};

use serde_json::Value;

use crate::soundcloud::error::SoundCloudError;
use crate::soundcloud::models::SoundCloudUser;

pub const KEYRING_ITEM_WEBVIEW_TOKEN: &str = "webview_oauth_token";
const CLIENT_ID_TTL: Duration = Duration::from_secs(30 * 60);
const SOUNDCLOUD_HOME: &str = "https://soundcloud.com/";

pub struct WebSession {
    token: RwLock<Option<String>>,
    account: RwLock<Option<SoundCloudUser>>,
    reauth_required: std::sync::atomic::AtomicBool,
    client_id_cache: RwLock<Option<(String, Instant)>>,
    http: reqwest::Client,
}

impl std::fmt::Debug for WebSession {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("WebSession")
            .field("has_token", &self.has_token())
            .field("has_account", &self.account().is_some())
            .field("reauth_required", &self.reauth_required())
            .field("has_client_id", &self.client_id_cache.read().map(|g| g.is_some()).unwrap_or(false))
            .finish()
    }
}

fn lookup_secret(item: &str) -> Option<String> {
    let output = Command::new("secret-tool")
        .args([
            "lookup",
            "service",
            "kay-music",
            "provider",
            "soundcloud",
            "item",
            item,
        ])
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let value = String::from_utf8(output.stdout).ok()?;
    let trimmed = value.trim();
    (!trimmed.is_empty()).then(|| trimmed.to_string())
}

fn store_secret(item: &str, value: &str) -> Result<(), SoundCloudError> {
    let mut child = Command::new("secret-tool")
        .args([
            "store",
            "--label=KAY Music SoundCloud WebView session",
            "service",
            "kay-music",
            "provider",
            "soundcloud",
            "item",
            item,
        ])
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
    let status = child
        .wait()
        .map_err(|_| SoundCloudError::KeyringWriteFailed)?;
    if status.success() {
        Ok(())
    } else {
        Err(SoundCloudError::KeyringWriteFailed)
    }
}

fn clear_secret(item: &str) -> Result<(), SoundCloudError> {
    let status = Command::new("secret-tool")
        .args([
            "clear",
            "service",
            "kay-music",
            "provider",
            "soundcloud",
            "item",
            item,
        ])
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

fn extract_api_client_id(html: &str) -> Result<String, SoundCloudError> {
    let marker = "window.__sc_hydration";
    let start = html
        .find(marker)
        .ok_or(SoundCloudError::ClientIdUnavailable)?;
    let rest = &html[start..];
    let eq = rest.find('=').ok_or(SoundCloudError::ClientIdUnavailable)?;
    let after = &rest[eq + 1..];
    let bytes = after.as_bytes();
    let mut i = 0;
    while i < bytes.len() && bytes[i].is_ascii_whitespace() {
        i += 1;
    }
    if i >= bytes.len() || bytes[i] != b'[' {
        return Err(SoundCloudError::ClientIdUnavailable);
    }
    let start_idx = i;
    let mut depth = 0i32;
    let mut in_string = false;
    let mut escaped = false;
    while i < bytes.len() {
        let b = bytes[i];
        if in_string {
            if escaped {
                escaped = false;
            } else if b == b'\\' {
                escaped = true;
            } else if b == b'"' {
                in_string = false;
            }
        } else {
            match b {
                b'"' => in_string = true,
                b'[' | b'{' => depth += 1,
                b']' | b'}' => {
                    depth -= 1;
                    if depth == 0 {
                        let json_text = &after[start_idx..=i];
                        let value: Value = serde_json::from_str(json_text)
                            .map_err(|_| SoundCloudError::ClientIdUnavailable)?;
                        for item in value.as_array().into_iter().flatten() {
                            if item.get("hydratable").and_then(Value::as_str) == Some("apiClient") {
                                if let Some(id) = item
                                    .get("data")
                                    .and_then(|d| d.get("id"))
                                    .and_then(Value::as_str)
                                {
                                    if is_valid_client_id(id) {
                                        return Ok(id.to_string());
                                    }
                                }
                            }
                        }
                        return Err(SoundCloudError::ClientIdUnavailable);
                    }
                }
                _ => {}
            }
        }
        i += 1;
    }
    Err(SoundCloudError::ClientIdUnavailable)
}

fn is_valid_client_id(value: &str) -> bool {
    value.len() == 32 && value.chars().all(|ch| ch.is_ascii_alphanumeric())
}

impl WebSession {
    pub fn new() -> Result<Self, SoundCloudError> {
        let http = crate::soundcloud::build_http_client()?;
        let token = lookup_secret(KEYRING_ITEM_WEBVIEW_TOKEN);
        Ok(Self {
            token: RwLock::new(token),
            account: RwLock::new(None),
            reauth_required: std::sync::atomic::AtomicBool::new(false),
            client_id_cache: RwLock::new(None),
            http,
        })
    }

    pub fn http(&self) -> reqwest::Client {
        self.http.clone()
    }

    pub fn has_token(&self) -> bool {
        self.token
            .read()
            .map(|guard| guard.as_ref().map(|t| !t.trim().is_empty()).unwrap_or(false))
            .unwrap_or(false)
    }

    pub fn token(&self) -> Option<String> {
        self.token
            .read()
            .ok()
            .and_then(|guard| guard.clone())
            .filter(|value| !value.trim().is_empty())
    }

    pub fn store_token(&self, token: &str) -> Result<(), SoundCloudError> {
        let trimmed = token.trim();
        if trimmed.is_empty() {
            return Err(SoundCloudError::InvalidSession);
        }
        store_secret(KEYRING_ITEM_WEBVIEW_TOKEN, trimmed)?;
        if let Ok(mut guard) = self.token.write() {
            *guard = Some(trimmed.to_string());
        }
        self.reauth_required
            .store(false, std::sync::atomic::Ordering::SeqCst);
        Ok(())
    }

    pub fn clear(&self) -> Result<(), SoundCloudError> {
        clear_secret(KEYRING_ITEM_WEBVIEW_TOKEN)?;
        if let Ok(mut guard) = self.token.write() {
            *guard = None;
        }
        if let Ok(mut guard) = self.account.write() {
            *guard = None;
        }
        self.reauth_required
            .store(false, std::sync::atomic::Ordering::SeqCst);
        Ok(())
    }

    pub fn account(&self) -> Option<SoundCloudUser> {
        self.account.read().ok().and_then(|guard| guard.clone())
    }

    pub fn set_account(&self, account: Option<SoundCloudUser>) {
        if let Ok(mut guard) = self.account.write() {
            *guard = account;
        }
    }

    pub fn reauth_required(&self) -> bool {
        self.reauth_required
            .load(std::sync::atomic::Ordering::SeqCst)
    }

    pub fn mark_reauth(&self) {
        self.reauth_required
            .store(true, std::sync::atomic::Ordering::SeqCst);
    }

    pub fn mark_verified(&self, account: SoundCloudUser) {
        self.set_account(Some(account));
        self.reauth_required
            .store(false, std::sync::atomic::Ordering::SeqCst);
    }

    pub fn is_connected(&self) -> bool {
        self.has_token() && self.account().is_some() && !self.reauth_required()
    }

    pub async fn client_id(&self) -> Result<String, SoundCloudError> {
        {
            if let Ok(guard) = self.client_id_cache.read() {
                if let Some((id, at)) = guard.as_ref() {
                    if at.elapsed() < CLIENT_ID_TTL && is_valid_client_id(id) {
                        return Ok(id.clone());
                    }
                }
            }
        }
        let response = self
            .http
            .get(SOUNDCLOUD_HOME)
            .send()
            .await
            .map_err(|_| SoundCloudError::Transport)?;
        if !response.status().is_success() {
            return Err(SoundCloudError::ClientIdUnavailable);
        }
        let html = response
            .text()
            .await
            .map_err(|_| SoundCloudError::Transport)?;
        let id = extract_api_client_id(&html)?;
        if let Ok(mut guard) = self.client_id_cache.write() {
            *guard = Some((id.clone(), Instant::now()));
        }
        Ok(id)
    }

    pub async fn refresh_client_id(&self) -> Result<String, SoundCloudError> {
        if let Ok(mut guard) = self.client_id_cache.write() {
            *guard = None;
        }
        self.client_id().await
    }

    /// Verifies the stored web token against `/me` and updates the cached
    /// account. Only a safe error category is returned; secrets stay internal.
    pub async fn verify(&self) -> Result<SoundCloudUser, SoundCloudError> {
        let Some(token) = self.token() else {
            return Err(SoundCloudError::NotConnected);
        };
        let client_id = self.client_id().await?;
        let url = format!(
            "https://api-v2.soundcloud.com/me?client_id={}",
            urlencoding(&client_id)
        );
        let response = self
            .http
            .get(url)
            .header("Accept", "application/json")
            .header("Authorization", format!("OAuth {token}"))
            .send()
            .await
            .map_err(|_| SoundCloudError::Transport)?;
        let status = response.status().as_u16();
        if status == 401 || status == 403 {
            self.mark_reauth();
            let _ = self.clear();
            self.mark_reauth();
            return Err(SoundCloudError::AuthorizationFailed);
        }
        if !(200..300).contains(&status) {
            return Err(SoundCloudError::from_http_status(status, None));
        }
        let body = response
            .text()
            .await
            .map_err(|_| SoundCloudError::Transport)?;
        let value: Value = serde_json::from_str(&body)
            .map_err(|_| SoundCloudError::UnexpectedResponse)?;
        let user = crate::soundcloud::models::parse_user(&value)?;
        self.mark_verified(user.clone());
        Ok(user)
    }
}

fn urlencoding(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for byte in value.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(byte as char)
            }
            other => out.push_str(&format!("%{other:02X}")),
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_api_client_id_from_hydration() {
        let html = r#"<script>window.__sc_hydration = [{"hydratable":"apiClient","data":{"id":"ABCDEFGHIJKLMNOPQRSTUVWXYZ012345","isExpiring":true}}];</script>"#;
        assert_eq!(
            extract_api_client_id(html).unwrap(),
            "ABCDEFGHIJKLMNOPQRSTUVWXYZ012345"
        );
        assert!(extract_api_client_id("no marker").is_err());
    }
}
