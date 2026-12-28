//! VK-WEB-02 — Connect Flow spike (temporary, isolated prototype).
//!
//! Scope of this module (deliberately narrow):
//!   * open an isolated WebView window with its own profile directory for the
//!     official VK login page (the user logs in there themselves);
//!   * read only the two session cookies we need through Tauri's Rust-side
//!     cookie API (never through the system browser, never logged);
//!   * exchange them for a short-lived `web_token` from Rust;
//!   * store the session cookies in the OS credential store (Windows
//!     Credential Manager or Linux Secret Service) through the shared
//!     `credential_store` module;
//!   * run read-only `audio.search` and `catalog.getAudio` requests and return
//!     sanitized metadata (no URLs, tokens or cookies in output/evidence).
//!
//! This module is NOT the VK Provider. It does not touch the Player Core,
//! queue, KINETIC, library, playlists or GStreamer. Network requests are made
//! through the system `curl` binary with secrets passed over stdin (never on
//! the command line) because adding an HTTP crate was out of scope for this
//! spike. A production provider must use a regular Rust HTTP client; session
//! storage already goes through the shared OS credential store.

use std::io::Write;
use std::process::{Command, Stdio};
use std::sync::Mutex;
use std::sync::mpsc;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::Deserialize;
use serde_json::{Value, json};
use tauri::{AppHandle, Manager, Url, WebviewUrl, WebviewWindowBuilder};

use crate::vk::session::{
    SessionCookies, clear_session_cookies, cookie_present, keyring_has_session,
    load_session_cookies, store_session_cookies,
};

const AUTH_WINDOW_LABEL: &str = "vk-web02-auth";
const AUTH_START_URL: &str = "https://m.vk.com/login";
const VK_USER_AGENT: &str =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:153.0) Gecko/20100101 Firefox/153.0";
const VK_WEB_TOKEN_URL: &str = "https://login.vk.ru/?act=web_token";
const VK_API_BASE: &str = "https://api.vk.ru/method/";
const VK_WEB_CLIENT_ID: &str = "6287487";
const VK_API_VERSION: &str = "5.282";

const AUTH_PROFILE_DIR: &str = "vk-web02-auth-profile";

fn evidence_path() -> std::path::PathBuf {
    std::env::temp_dir().join("kay-vk-web02-evidence.json")
}

#[derive(Default)]
pub struct VkWeb02State {
    inner: Mutex<VkWeb02Inner>,
}

#[derive(Default)]
struct VkWeb02Inner {
    token: Option<CachedToken>,
    flow_running: bool,
    summary: Option<Value>,
}

struct CachedToken {
    value: String,
    expires: i64,
    #[allow(dead_code)]
    user_id: i64,
}

struct Token {
    value: String,
    expires: i64,
    user_id: i64,
}

fn now_unix() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

fn percent_encode(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for byte in input.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(byte as char);
            }
            other => out.push_str(&format!("%{other:02X}")),
        }
    }
    out
}

/// Escape a value for a curl config file (`curl -K -`).
fn config_escape(input: &str) -> String {
    let mut out = String::with_capacity(input.len() + 8);
    for ch in input.chars() {
        match ch {
            '\\' => out.push_str("\\\\"),
            '"' => out.push_str("\\\""),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            other => out.push(other),
        }
    }
    out
}

/// POST a form body and return `(http_status, response_body)`.
///
/// The whole curl configuration (URL, headers, cookies, body) is passed via
/// stdin so secrets never appear in the process argument list or logs.
fn curl_post_form(
    url: &str,
    headers: &[(&str, &str)],
    body: &str,
    cookie: Option<&str>,
) -> Result<(u16, String), String> {
    let mut config = String::from("silent\nshow-error\nmax-time = 25\n");
    config.push_str(&format!("url = \"{}\"\n", config_escape(url)));
    config.push_str("request = \"POST\"\n");
    for (name, value) in headers {
        config.push_str(&format!(
            "header = \"{}: {}\"\n",
            config_escape(name),
            config_escape(value)
        ));
    }
    if let Some(cookie_value) = cookie {
        config.push_str(&format!("cookie = \"{}\"\n", config_escape(cookie_value)));
    }
    config.push_str(&format!("data = \"{}\"\n", config_escape(body)));
    config.push_str("write-out = \"\\nKAYHTTP:%{http_code}\"\n");

    let mut child = Command::new("curl")
        .args(["-K", "-"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| "HTTPS client is not available".to_string())?;

    if let Some(mut stdin) = child.stdin.take() {
        stdin
            .write_all(config.as_bytes())
            .map_err(|_| "failed to send HTTPS request".to_string())?;
    }

    let output = child
        .wait_with_output()
        .map_err(|_| "HTTPS request failed".to_string())?;
    if !output.status.success() {
        return Err("HTTPS request failed".to_string());
    }
    let text = String::from_utf8_lossy(&output.stdout).to_string();
    let marker = "\nKAYHTTP:";
    let Some(pos) = text.rfind(marker) else {
        return Err("unexpected HTTPS response".to_string());
    };
    let status = text[pos + marker.len()..]
        .trim()
        .parse::<u16>()
        .unwrap_or(0);
    let response_body = text[..pos].to_string();
    Ok((status, response_body))
}

// ---------------------------------------------------------------------------
// Session storage is handled by `crate::credential_store` (VK-WEB-02 items).
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// VK web_token exchange.
// ---------------------------------------------------------------------------

#[derive(Deserialize)]
struct WebTokenEnvelope {
    #[serde(rename = "type")]
    kind: String,
    #[serde(default)]
    data: Option<WebTokenData>,
    #[serde(default)]
    error_code: Option<String>,
    #[serde(default)]
    error_info: Option<String>,
}

#[derive(Deserialize)]
struct WebTokenData {
    access_token: String,
    expires: i64,
    user_id: i64,
}

fn exchange_web_token(cookies: &SessionCookies) -> Result<Token, String> {
    let cookie_header = format!("p={}; remixsid={}", cookies.p, cookies.remixsid);
    let headers = [
        ("user-agent", VK_USER_AGENT),
        ("content-type", "application/x-www-form-urlencoded"),
        ("origin", "https://vk.ru"),
        ("referer", "https://vk.ru/"),
        ("accept", "*/*"),
    ];
    let body = format!("version=1&app_id={VK_WEB_CLIENT_ID}");
    let (status, response_body) =
        curl_post_form(VK_WEB_TOKEN_URL, &headers, &body, Some(&cookie_header))?;
    if status != 200 {
        return Err(format!("web_token exchange failed (HTTP {status})"));
    }
    let envelope: WebTokenEnvelope = serde_json::from_str(&response_body)
        .map_err(|_| "web_token exchange returned unexpected data".to_string())?;
    if envelope.kind != "okay" {
        let code = envelope.error_code.unwrap_or_else(|| "unknown".to_string());
        let info = envelope.error_info.unwrap_or_default();
        return Err(format!(
            "web_token rejected (code {code}{})",
            if info.is_empty() {
                String::new()
            } else {
                format!(", {info}")
            }
        ));
    }
    let data = envelope
        .data
        .ok_or_else(|| "web_token response contained no session".to_string())?;
    Ok(Token {
        value: data.access_token,
        expires: data.expires,
        user_id: data.user_id,
    })
}

fn ensure_token(app: &AppHandle) -> Result<Token, String> {
    let state = app.state::<VkWeb02State>();
    {
        let inner = state
            .inner
            .lock()
            .map_err(|_| "prototype state is unavailable".to_string())?;
        if let Some(cached) = inner.token.as_ref() {
            if cached.expires - now_unix() > 600 {
                return Ok(Token {
                    value: cached.value.clone(),
                    expires: cached.expires,
                    user_id: cached.user_id,
                });
            }
        }
    }
    let cookies = load_session_cookies()
        .map_err(|error| error.to_string())?
        .ok_or_else(|| "VK session is not connected".to_string())?;
    let token = exchange_web_token(&cookies)?;
    let mut inner = state
        .inner
        .lock()
        .map_err(|_| "prototype state is unavailable".to_string())?;
    inner.token = Some(CachedToken {
        value: token.value.clone(),
        expires: token.expires,
        user_id: token.user_id,
    });
    Ok(token)
}

// ---------------------------------------------------------------------------
// Isolated auth window + cookie access.
// ---------------------------------------------------------------------------

fn auth_profile_dir(app: &AppHandle) -> Result<std::path::PathBuf, String> {
    let base = app
        .path()
        .app_data_dir()
        .map_err(|_| "app data directory is unavailable".to_string())?;
    Ok(base.join(AUTH_PROFILE_DIR))
}

fn cleanup_auth_profile(app: &AppHandle) {
    if let Ok(dir) = auth_profile_dir(app) {
        let _ = std::fs::remove_dir_all(dir);
    }
}

fn open_auth_window(app: &AppHandle) -> Result<(), String> {
    let (tx, rx) = mpsc::channel();
    let app_for_main = app.clone();
    app.run_on_main_thread(move || {
        let result = (|| -> Result<(), String> {
            if let Some(existing) = app_for_main.get_webview_window(AUTH_WINDOW_LABEL) {
                let _ = existing.close();
            }
            let data_dir = auth_profile_dir(&app_for_main)?;
            // Keep the isolated profile between opens: the user may already be
            // logged in there. Explicit disconnect/cancel may clear it.
            std::fs::create_dir_all(&data_dir)
                .map_err(|_| "failed to create isolated VK profile directory".to_string())?;
            let url: Url = AUTH_START_URL
                .parse()
                .map_err(|_| "invalid VK authorization URL".to_string())?;
            let window = WebviewWindowBuilder::new(
                &app_for_main,
                AUTH_WINDOW_LABEL,
                WebviewUrl::External(url),
            )
            .title("KAY Music — VK login (prototype)")
            .inner_size(1100.0, 820.0)
            .center()
            .data_directory(data_dir)
            .build()
            .map_err(|_| "failed to open isolated VK auth window".to_string())?;
            let _ = window.set_focus();
            Ok(())
        })();
        let _ = tx.send(result);
    })
    .map_err(|_| "failed to schedule auth window on the main thread".to_string())?;
    rx.recv()
        .map_err(|_| "main thread did not respond".to_string())?
}

fn close_auth_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(AUTH_WINDOW_LABEL) {
        let _ = window.close();
    }
}

/// Read only the two session cookies we need from the isolated webview.
/// Returns cookie *names* only; values never leave this module except to be
/// sent to `web_token` and stored in the OS keyring.
fn read_session_cookies(app: &AppHandle) -> Result<(Vec<String>, Option<SessionCookies>), String> {
    let (tx, rx) = mpsc::channel();
    let app_for_main = app.clone();
    app.run_on_main_thread(move || {
        let result = (|| -> Result<(Vec<String>, Option<SessionCookies>), String> {
            let Some(window) = app_for_main.get_webview_window(AUTH_WINDOW_LABEL) else {
                return Err("auth window is not open".to_string());
            };
            let mut found_p: Option<String> = None;
            let mut found_remixsid: Option<String> = None;
            let mut names: Vec<String> = Vec::new();
            for raw_url in [
                "https://vk.ru/",
                "https://vk.com/",
                "https://id.vk.ru/",
                "https://login.vk.ru/",
            ] {
                let Ok(url) = raw_url.parse::<Url>() else {
                    continue;
                };
                let Ok(cookies) = window.cookies_for_url(url) else {
                    continue;
                };
                for cookie in cookies {
                    let name = cookie.name().to_string();
                    if name != "p" && name != "remixsid" {
                        continue;
                    }
                    if !names.contains(&name) {
                        names.push(name.clone());
                    }
                    if name == "p" && found_p.is_none() {
                        found_p = Some(cookie.value().to_string());
                    }
                    if name == "remixsid" && found_remixsid.is_none() {
                        found_remixsid = Some(cookie.value().to_string());
                    }
                }
            }
            if found_p.is_none() || found_remixsid.is_none() {
                if let Ok(cookies) = window.cookies() {
                    for cookie in cookies {
                        let name = cookie.name().to_string();
                        if name != "p" && name != "remixsid" {
                            continue;
                        }
                        if !names.contains(&name) {
                            names.push(name.clone());
                        }
                        if name == "p" && found_p.is_none() {
                            found_p = Some(cookie.value().to_string());
                        }
                        if name == "remixsid" && found_remixsid.is_none() {
                            found_remixsid = Some(cookie.value().to_string());
                        }
                    }
                }
            }
            let session = match (found_p, found_remixsid) {
                (Some(p), Some(remixsid)) => Some(SessionCookies { p, remixsid }),
                _ => None,
            };
            Ok((names, session))
        })();
        let _ = tx.send(result);
    })
    .map_err(|_| "failed to read cookies on the main thread".to_string())?;
    rx.recv()
        .map_err(|_| "main thread did not respond".to_string())?
}

// ---------------------------------------------------------------------------
// Read-only VK API requests.
// ---------------------------------------------------------------------------

fn vk_method_call(method: &str, token: &str, params: &[(&str, &str)]) -> Result<Value, String> {
    let url = format!(
        "{VK_API_BASE}{method}?v={VK_API_VERSION}&access_token={}",
        percent_encode(token)
    );
    let headers = [
        ("user-agent", VK_USER_AGENT),
        ("content-type", "application/x-www-form-urlencoded"),
        ("accept", "*/*"),
    ];
    let body = params
        .iter()
        .map(|(key, value)| format!("{}={}", percent_encode(key), percent_encode(value)))
        .collect::<Vec<_>>()
        .join("&");
    let (status, response_body) = curl_post_form(&url, &headers, &body, None)?;
    if status != 200 {
        return Err(format!("{method} failed (HTTP {status})"));
    }
    let value: Value = serde_json::from_str(&response_body)
        .map_err(|_| format!("{method} returned unexpected data"))?;
    if let Some(error) = value.get("error") {
        let code = error
            .get("error_code")
            .and_then(|v| v.as_i64())
            .unwrap_or(0);
        let msg = error
            .get("error_msg")
            .and_then(|v| v.as_str())
            .unwrap_or("unknown error");
        return Err(format!("{method} API error {code}: {msg}"));
    }
    Ok(value)
}

fn fetch_account_name(token: &str) -> Option<String> {
    let value = vk_method_call("users.get", token, &[]).ok()?;
    let user = value.get("response")?.as_array()?.first()?;
    let first = user.get("first_name").and_then(|v| v.as_str()).unwrap_or("");
    let last = user.get("last_name").and_then(|v| v.as_str()).unwrap_or("");
    let name = format!("{} {}", first.trim(), last.trim());
    let name = name.trim();
    if name.is_empty() {
        None
    } else {
        Some(name.to_string())
    }
}

fn url_looks_m3u8(value: Option<&Value>) -> bool {
    let Some(raw) = value.and_then(|v| v.as_str()) else {
        return false;
    };
    if raw.is_empty() {
        return false;
    }
    let path = raw.split('?').next().unwrap_or("");
    path.ends_with(".m3u8")
}

fn sanitize_audio(item: &Value) -> Value {
    let thumb_present = item
        .get("thumb")
        .and_then(|t| t.get("photo_300"))
        .and_then(|v| v.as_str())
        .map(|s| !s.is_empty())
        .unwrap_or(false);
    let artists_count = item
        .get("main_artists")
        .and_then(|v| v.as_array())
        .map(|a| a.len())
        .unwrap_or(0);
    json!({
        "id": item.get("id"),
        "ownerId": item.get("owner_id"),
        "title": item.get("title"),
        "artist": item.get("artist"),
        "durationSec": item.get("duration"),
        "explicit": item.get("is_explicit"),
        "hasLyricsFlag": item.get("has_lyrics").and_then(|v| v.as_bool()).unwrap_or(false),
        "hasAudioUrl": item.get("url").and_then(|v| v.as_str()).map(|s| !s.is_empty()).unwrap_or(false),
        "audioUrlLooksM3u8": url_looks_m3u8(item.get("url")),
        "hasThumb": thumb_present,
        "albumTitle": item.get("album").and_then(|a| a.get("title")).and_then(|v| v.as_str()),
        "artistsCount": artists_count,
    })
}

fn test_audio_search(token: &str, query: &str) -> Result<Value, String> {
    let value = vk_method_call("audio.search", token, &[("q", query), ("offset", "0")])?;
    let response = value.get("response").cloned().unwrap_or(Value::Null);
    let total = response.get("count").and_then(|v| v.as_i64()).unwrap_or(0);
    let items: Vec<Value> = response
        .get("items")
        .and_then(|v| v.as_array())
        .map(|arr| arr.iter().take(5).map(sanitize_audio).collect())
        .unwrap_or_default();
    Ok(json!({
        "ok": true,
        "count": total,
        "returned": items.len(),
        "sample": items,
    }))
}

fn test_catalog_get_audio(token: &str) -> Result<Value, String> {
    let value = vk_method_call("catalog.getAudio", token, &[("need_blocks", "1")])?;
    let response = value.get("response").cloned().unwrap_or(Value::Null);
    let catalog = response
        .get("catalog")
        .cloned()
        .unwrap_or_else(|| response.clone());
    let sections: Vec<Value> = catalog
        .get("sections")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|section| {
                    Some(json!({
                        "id": section.get("id"),
                        "title": section.get("title"),
                    }))
                })
                .take(20)
                .collect()
        })
        .unwrap_or_default();
    let recent_audios = response
        .get("audios")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .take(3)
                .map(sanitize_audio)
                .collect::<Vec<Value>>()
        })
        .unwrap_or_default();
    let recent_count = response
        .get("audios")
        .and_then(|v| v.as_array())
        .map(|arr| arr.len())
        .unwrap_or(0);
    let playlists_count = response
        .get("playlists")
        .and_then(|v| v.as_array())
        .map(|arr| arr.len())
        .unwrap_or(0);
    Ok(json!({
        "ok": true,
        "defaultSection": catalog.get("default_section"),
        "sectionsCount": sections.len(),
        "sections": sections,
        "recentAudiosCount": recent_count,
        "recentAudiosSample": recent_audios,
        "playlistsCount": playlists_count,
    }))
}

// ---------------------------------------------------------------------------
// Sanitized evidence (no cookies, no tokens, no URLs).
// ---------------------------------------------------------------------------

fn write_evidence(value: &Value) {
    if let Ok(bytes) = serde_json::to_vec_pretty(value) {
        let _ = std::fs::write(evidence_path(), bytes);
    }
}

fn collect_cookie_diagnostics(app: &AppHandle) -> Result<Value, String> {
    let (tx, rx) = mpsc::channel();
    let app_for_main = app.clone();
    app.run_on_main_thread(move || {
        let result = (|| -> Result<Value, String> {
            let Some(window) = app_for_main.get_webview_window(AUTH_WINDOW_LABEL) else {
                return Ok(json!({ "windowPresent": false }));
            };
            let url_host = window
                .url()
                .ok()
                .and_then(|u| u.host_str().map(|s| s.to_string()));
            let mut by_url = Vec::new();
            for raw_url in [
                "https://vk.ru/",
                "https://vk.com/",
                "https://id.vk.ru/",
                "https://login.vk.ru/",
                "https://m.vk.ru/",
            ] {
                let started = Instant::now();
                let Ok(url) = raw_url.parse::<Url>() else {
                    continue;
                };
                match window.cookies_for_url(url) {
                    Ok(cookies) => {
                        let names: Vec<String> = cookies
                            .iter()
                            .map(|cookie| cookie.name().to_string())
                            .collect();
                        by_url.push(json!({
                            "url": raw_url,
                            "ok": true,
                            "count": cookies.len(),
                            "hasP": names.iter().any(|name| name == "p"),
                            "hasRemixsid": names.iter().any(|name| name == "remixsid"),
                            "names": names,
                            "elapsedMs": started.elapsed().as_millis() as u64,
                        }));
                    }
                    Err(_) => by_url.push(json!({
                        "url": raw_url,
                        "ok": false,
                        "error": "cookies_for_url returned an error",
                        "elapsedMs": started.elapsed().as_millis() as u64,
                    })),
                }
            }
            let all_cookies = match window.cookies() {
                Ok(cookies) => {
                    let names: Vec<String> = cookies
                        .iter()
                        .map(|cookie| cookie.name().to_string())
                        .collect();
                    json!({
                        "ok": true,
                        "count": cookies.len(),
                        "hasP": names.iter().any(|name| name == "p"),
                        "hasRemixsid": names.iter().any(|name| name == "remixsid"),
                        "names": names,
                    })
                }
                Err(_) => json!({ "ok": false, "error": "cookies returned an error" }),
            };
            Ok(json!({
                "windowPresent": true,
                "urlHost": url_host,
                "byUrl": by_url,
                "allCookies": all_cookies,
            }))
        })();
        let _ = tx.send(result);
    })
    .map_err(|_| "failed to schedule cookie diagnostics on the main thread".to_string())?;
    rx.recv()
        .map_err(|_| "main thread did not return cookie diagnostics".to_string())?
}

fn full_flow(app: &AppHandle) -> Result<Value, String> {
    let mut evidence = json!({
        "stage": "waiting_login",
        "windowOpened": app.get_webview_window(AUTH_WINDOW_LABEL).is_some(),
        "startHost": "vk.ru",
        "errors": [],
    });
    write_evidence(&evidence);
    eprintln!("[vk-web02] auth window open, waiting for user login");

    // 1. Wait until the user completes login in the isolated window and both
    //    session cookies become visible to the Rust cookie API.
    let mut session: Option<SessionCookies> = None;
    let mut cookie_names: Vec<String> = Vec::new();
    std::thread::sleep(Duration::from_secs(2));
    match collect_cookie_diagnostics(app) {
        Ok(diag) => {
            evidence["cookieDiagnostics"] = diag;
            write_evidence(&evidence);
            eprintln!("[vk-web02] cookie diagnostics collected");
        }
        Err(error) => {
            evidence["cookieDiagnosticsError"] = json!(error);
            write_evidence(&evidence);
        }
    }
    for iteration in 0..14400 {
        let window_present = app.get_webview_window(AUTH_WINDOW_LABEL).is_some();
        if !window_present {
            // Re-check once after a short delay: never destroy the isolated
            // profile here, it may still hold an authenticated VK session.
            std::thread::sleep(Duration::from_millis(500));
            if app.get_webview_window(AUTH_WINDOW_LABEL).is_none() {
                evidence["stage"] = json!("cancelled_or_window_closed");
                evidence["windowPresentAtExit"] = json!(false);
                evidence["webviewLabelsAtExit"] =
                    json!(app.webview_windows().keys().cloned().collect::<Vec<_>>());
                write_evidence(&evidence);
                eprintln!("[vk-web02] window missing during poll (iteration {iteration})");
                return Ok(evidence);
            }
        }
        match read_session_cookies(app) {
            Ok((names, found)) => {
                cookie_names = names;
                if found.is_some() {
                    session = found;
                    break;
                }
            }
            Err(_) => {
                // Window might be mid-navigation; keep polling.
            }
        }
        if iteration == 10 {
            if let Ok(diag) = collect_cookie_diagnostics(app) {
                evidence["cookieDiagnostics"] = diag;
                write_evidence(&evidence);
            }
        }
        std::thread::sleep(Duration::from_secs(1));
    }
    let Some(cookies) = session else {
        evidence["stage"] = json!("login_timeout");
        evidence["cookieNamesSeen"] = json!(cookie_names);
        write_evidence(&evidence);
        return Ok(evidence);
    };
    evidence["stage"] = json!("cookies_found");
    evidence["cookieNames"] = json!(["p", "remixsid"]);
    write_evidence(&evidence);
    eprintln!("[vk-web02] session cookies detected: p, remixsid");

    // 2. Store the session in the OS keyring.
    if let Err(error) = store_session_cookies(&cookies) {
        evidence["errors"] = json!([format!("keyring store: {error}")]);
        evidence["stage"] = json!("keyring_store_failed");
        write_evidence(&evidence);
        return Ok(evidence);
    }
    let stored = keyring_has_session().unwrap_or(false);
    evidence["keyringStored"] = json!(stored);
    eprintln!("[vk-web02] keyring session present: {stored}");

    // 3. First web_token exchange.
    let token1 = match exchange_web_token(&cookies) {
        Ok(token) => token,
        Err(error) => {
            evidence["errors"] = json!([format!("web_token: {error}")]);
            evidence["stage"] = json!("web_token_failed");
            write_evidence(&evidence);
            return Ok(evidence);
        }
    };
    let lifetime1 = token1.expires - now_unix();
    eprintln!("[vk-web02] web_token ok, lifetime={}s", lifetime1);
    evidence["webToken"] = json!({
        "ok": true,
        "userIdPresent": token1.user_id > 0,
        "lifetimeSeconds": lifetime1,
        "tokenStartsWithVk1": token1.value.starts_with("vk1."),
    });

    // 4. Refresh test: call web_token a second time with the same cookies.
    match exchange_web_token(&cookies) {
        Ok(token2) => {
            let lifetime2 = token2.expires - now_unix();
            evidence["webTokenRefresh"] = json!({
                "ok": true,
                "userIdSame": token2.user_id == token1.user_id,
                "tokenChanged": token2.value != token1.value,
                "lifetimeSeconds": lifetime2,
                "expiresNotEarlier": token2.expires >= token1.expires,
            });
            // Cache the fresh token in memory only.
            if let Ok(mut inner) = app.state::<VkWeb02State>().inner.lock() {
                inner.token = Some(CachedToken {
                    value: token2.value.clone(),
                    expires: token2.expires,
                    user_id: token2.user_id,
                });
            }
        }
        Err(error) => {
            let errors = evidence["errors"].as_array_mut();
            if let Some(list) = errors {
                list.push(json!(format!("web_token refresh: {error}")));
            }
            evidence["webTokenRefresh"] = json!({ "ok": false });
        }
    }

    // 5. Close the isolated window and remove its temporary profile.
    close_auth_window(app);
    std::thread::sleep(Duration::from_millis(500));
    cleanup_auth_profile(app);

    // 6. Read-only API requests with the fresh web token.
    let token_for_requests = ensure_token(app).ok().map(|t| t.value).or_else(|| {
        if let Ok(inner) = app.state::<VkWeb02State>().inner.lock() {
            inner.token.as_ref().map(|c| c.value.clone())
        } else {
            None
        }
    });
    if let Some(token) = token_for_requests {
        match test_audio_search(&token, "Imagine Dragons") {
            Ok(result) => evidence["audioSearch"] = result,
            Err(error) => {
                evidence["audioSearch"] = json!({ "ok": false, "error": error });
            }
        }
        match test_catalog_get_audio(&token) {
            Ok(result) => evidence["catalogGetAudio"] = result,
            Err(error) => {
                evidence["catalogGetAudio"] = json!({ "ok": false, "error": error });
            }
        }
    } else {
        evidence["errors"]
            .as_array_mut()
            .map(|list| list.push(json!("no token available for API requests")));
    }
    evidence["stage"] = json!("tested");
    write_evidence(&evidence);
    eprintln!(
        "[vk-web02] audio.search ok={} catalog.getAudio ok={}",
        evidence["audioSearch"]["ok"], evidence["catalogGetAudio"]["ok"]
    );

    // 7. Optional disconnect test (explicit env flag only; keep the session
    //    in the keyring by default so the next stage can reuse it).
    let auto_disconnect = std::env::var("KAY_VK_WEB02_AUTO_DISCONNECT")
        .map(|value| value == "1")
        .unwrap_or(false);
    if auto_disconnect {
        let disconnect_ok = clear_session_cookies().is_ok();
        let still_present = keyring_has_session().unwrap_or(true);
        if let Ok(mut inner) = app.state::<VkWeb02State>().inner.lock() {
            inner.token = None;
        }
        evidence["disconnect"] = json!({
            "tested": true,
            "ok": disconnect_ok && !still_present,
            "keyringAfterDisconnect": still_present,
        });
        eprintln!("[vk-web02] disconnect ok={}", evidence["disconnect"]["ok"]);
    } else {
        evidence["disconnect"] = json!({
            "tested": false,
            "keyringHasSession": keyring_has_session().unwrap_or(false),
        });
    }
    evidence["stage"] = json!("complete");
    write_evidence(&evidence);
    Ok(evidence)
}

pub fn maybe_autostart(app: AppHandle) {
    let enabled = std::env::var("KAY_VK_WEB02_AUTOSTART")
        .map(|v| v == "1")
        .unwrap_or(false);
    if !enabled {
        return;
    }
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(1500));
        {
            let state = app.state::<VkWeb02State>();
            if let Ok(mut inner) = state.inner.lock() {
                if inner.flow_running {
                    return;
                }
                inner.flow_running = true;
            }
        }
        if let Err(error) = open_auth_window(&app) {
            write_evidence(&json!({ "stage": "open_window_failed", "error": error }));
            if let Ok(mut inner) = app.state::<VkWeb02State>().inner.lock() {
                inner.flow_running = false;
            }
            return;
        }
        match full_flow(&app) {
            Ok(evidence) => {
                if let Ok(mut inner) = app.state::<VkWeb02State>().inner.lock() {
                    inner.flow_running = false;
                    inner.summary = Some(evidence);
                }
            }
            Err(error) => {
                write_evidence(&json!({ "stage": "flow_error", "error": error }));
                if let Ok(mut inner) = app.state::<VkWeb02State>().inner.lock() {
                    inner.flow_running = false;
                }
            }
        }
    });
}

// ---------------------------------------------------------------------------
// Tauri commands used by the temporary prototype panel.
// ---------------------------------------------------------------------------

#[tauri::command(async)]
pub fn vk_web02_open_auth(app: AppHandle) -> Result<Value, String> {
    open_auth_window(&app)?;
    Ok(json!({ "ok": true, "windowOpen": true }))
}

#[tauri::command(async)]
pub fn vk_web02_cancel_auth(app: AppHandle) -> Result<Value, String> {
    close_auth_window(&app);
    std::thread::sleep(Duration::from_millis(300));
    cleanup_auth_profile(&app);
    Ok(json!({ "ok": true, "windowOpen": false }))
}

#[tauri::command(async)]
pub fn vk_web02_complete_auth(app: AppHandle) -> Result<Value, String> {
    let (names, session) = read_session_cookies(&app)?;
    let Some(cookies) = session else {
        return Ok(json!({
            "ok": false,
            "reason": "session cookies are not available yet",
            "cookieNamesSeen": names,
        }));
    };
    store_session_cookies(&cookies).map_err(|error| error.to_string())?;
    let token = exchange_web_token(&cookies)?;
    let account_name = fetch_account_name(&token.value);
    if let Ok(mut inner) = app.state::<VkWeb02State>().inner.lock() {
        inner.token = Some(CachedToken {
            value: token.value,
            expires: token.expires,
            user_id: token.user_id,
        });
    }
    let summary = json!({
        "ok": true,
        "connected": true,
        "accountName": account_name,
        "stage": "complete_manual",
        "cookieNames": ["p", "remixsid"],
        "keyringStored": keyring_has_session().unwrap_or(false),
        "webToken": {
            "ok": true,
            "userIdPresent": token.user_id > 0,
            "lifetimeSeconds": token.expires - now_unix(),
        },
    });
    write_evidence(&summary);
    if let Ok(mut inner) = app.state::<VkWeb02State>().inner.lock() {
        inner.summary = Some(summary.clone());
    }
    close_auth_window(&app);
    std::thread::sleep(Duration::from_millis(300));
    cleanup_auth_profile(&app);
    Ok(summary)
}

#[tauri::command(async)]
pub fn vk_web02_refresh(app: AppHandle) -> Result<Value, String> {
    let cookies = load_session_cookies()
        .map_err(|error| error.to_string())?
        .ok_or_else(|| "VK session is not connected".to_string())?;
    let token = exchange_web_token(&cookies)?;
    let lifetime = token.expires - now_unix();
    let account_name = fetch_account_name(&token.value);
    if let Ok(mut inner) = app.state::<VkWeb02State>().inner.lock() {
        inner.token = Some(CachedToken {
            value: token.value,
            expires: token.expires,
            user_id: token.user_id,
        });
    }
    Ok(json!({
        "ok": true,
        "connected": true,
        "refreshed": true,
        "accountName": account_name,
        "userIdPresent": token.user_id > 0,
        "lifetimeSeconds": lifetime,
    }))
}

#[tauri::command(async)]
pub fn vk_web02_test_requests(app: AppHandle, query: String) -> Result<Value, String> {
    let token = ensure_token(&app)?;
    let search = match test_audio_search(&token.value, &query) {
        Ok(value) => value,
        Err(error) => json!({ "ok": false, "error": error }),
    };
    let catalog = match test_catalog_get_audio(&token.value) {
        Ok(value) => value,
        Err(error) => json!({ "ok": false, "error": error }),
    };
    let summary = json!({
        "ok": true,
        "audioSearch": search,
        "catalogGetAudio": catalog,
    });
    if let Ok(mut inner) = app.state::<VkWeb02State>().inner.lock() {
        inner.summary = Some(summary.clone());
    }
    Ok(summary)
}

#[tauri::command(async)]
pub fn vk_web02_disconnect(app: AppHandle) -> Result<Value, String> {
    close_auth_window(&app);
    std::thread::sleep(Duration::from_millis(200));
    clear_session_cookies().map_err(|error| error.to_string())?;
    cleanup_auth_profile(&app);
    if let Ok(mut inner) = app.state::<VkWeb02State>().inner.lock() {
        inner.token = None;
        inner.flow_running = false;
    }
    let present = keyring_has_session().unwrap_or(true);
    Ok(json!({ "ok": !present, "connected": present }))
}

#[tauri::command(async)]
pub fn vk_web02_diag(app: AppHandle) -> Result<Value, String> {
    let diag = collect_cookie_diagnostics(&app)?;
    let window_labels: Vec<String> = app.webview_windows().keys().cloned().collect();
    let keyring = json!({
        "p": cookie_present("p").map_err(|error| error.to_string())?,
        "remixsid": cookie_present("remixsid").map_err(|error| error.to_string())?,
    });
    Ok(json!({
        "diagnostics": diag,
        "webviewLabels": window_labels,
        "keyring": keyring,
        "evidenceFile": std::fs::read(evidence_path())
            .ok()
            .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok()),
    }))
}

#[tauri::command(async)]
pub fn vk_web02_status(app: AppHandle) -> Result<Value, String> {
    let keyring = keyring_has_session().unwrap_or(false);
    let state = app.state::<VkWeb02State>();
    let inner = state
        .inner
        .lock()
        .map_err(|_| "prototype state is unavailable".to_string())?;
    let cached = inner.token.as_ref().map(|token| {
        json!({
            "present": true,
            "expiresInSeconds": token.expires - now_unix(),
            "userIdPresent": token.user_id > 0,
        })
    });
    let summary = inner.summary.clone().or_else(|| {
        std::fs::read(evidence_path())
            .ok()
            .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
    });
    Ok(json!({
        "prototype": "VK-WEB-02",
        "windowOpen": app.get_webview_window(AUTH_WINDOW_LABEL).is_some(),
        "keyringHasSession": keyring,
        "flowRunning": inner.flow_running,
        "cachedToken": cached,
        "summary": summary,
    }))
}
