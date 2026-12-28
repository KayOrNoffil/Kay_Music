//! Tauri commands for SoundCloud search/catalog and OAuth connection
//! (SC-03 + SC-02B).
//!
//! Secrets/tokens never cross the IPC boundary: commands return only safe
//! status projections and auth outcomes. OAuth network work happens in Rust;
//! the browser is opened via the existing opener plugin.

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{mpsc, Mutex};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::{Emitter, Manager, Url, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_opener::OpenerExt;

use crate::soundcloud::api::DEFAULT_SEARCH_LIMIT;
use crate::soundcloud::error::SoundCloudError;
use crate::soundcloud::http::{ReqwestTransport, build_http_client};
use crate::soundcloud::models::{SoundCloudSearchKind, SoundCloudSearchPage};
use crate::soundcloud::oauth::{
    DEFAULT_OAUTH_TIMEOUT, LoopbackCallbackServer, OAuthFlow, SoundCloudOAuthClient,
    complete_authorization, current_unix_time,
};
use crate::soundcloud::provider::{SoundCloudProvider, SoundCloudProviderStatus};
use crate::soundcloud::session::{
    SoundCloudAppCredentials, SoundCloudSessionManager, SoundCloudSessionStatus,
};
use crate::soundcloud::web_api::SoundCloudLibrarySection;
use crate::soundcloud::web_session::WebSession;

pub const SOUNDCLOUD_AUTH_EVENT: &str = "soundcloud-auth-changed";

struct PendingAuth {
    id: u64,
    cancel: Arc<AtomicBool>,
}

const WEB_AUTH_WINDOW_LABEL: &str = "soundcloud-web-auth";
const WEB_SIGNIN_URL: &str = "https://soundcloud.com/signin";

pub struct SoundCloudWebAuthState {
    session: Arc<WebSession>,
    pending: Mutex<Option<PendingAuth>>,
    last_error: Mutex<Option<String>>,
    next_id: AtomicU64,
}

impl std::fmt::Debug for SoundCloudWebAuthState {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("SoundCloudWebAuthState")
            .field("pending", &self.is_pending())
            .finish()
    }
}

impl SoundCloudWebAuthState {
    pub fn new(session: Arc<WebSession>) -> Self {
        Self {
            session,
            pending: Mutex::new(None),
            last_error: Mutex::new(None),
            next_id: AtomicU64::new(1),
        }
    }

    pub fn session(&self) -> Arc<WebSession> {
        Arc::clone(&self.session)
    }

    pub fn is_pending(&self) -> bool {
        self.pending
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .is_some()
    }

    fn begin_pending(&self) -> Result<(u64, Arc<AtomicBool>), String> {
        let mut pending = self
            .pending
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if pending.is_some() {
            return Err("SoundCloud authorization is already in progress".to_string());
        }
        let id = self.next_id.fetch_add(1, Ordering::SeqCst);
        let cancel = Arc::new(AtomicBool::new(false));
        *pending = Some(PendingAuth {
            id,
            cancel: Arc::clone(&cancel),
        });
        Ok((id, cancel))
    }

    fn finish_pending(&self, id: u64) {
        let mut pending = self
            .pending
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if pending.as_ref().map(|entry| entry.id) == Some(id) {
            *pending = None;
        }
    }

    fn cancel_pending(&self) -> bool {
        let pending = self
            .pending
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some(entry) = pending.as_ref() {
            entry.cancel.store(true, Ordering::SeqCst);
            true
        } else {
            false
        }
    }

    fn last_error(&self) -> Option<String> {
        self.last_error
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone()
    }

    fn set_last_error(&self, error: Option<String>) {
        *self
            .last_error
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = error;
    }
}

fn build_web_auth_status(state: &SoundCloudWebAuthState) -> SoundCloudAuthStatus {
    let session = &state.session;
    let account = session.account();
    let connected = session.is_connected();
    let blocking_reason = if connected {
        None
    } else if session.reauth_required() {
        Some("webview_reauth_required".to_string())
    } else {
        Some("webview_auth_required".to_string())
    };
    SoundCloudAuthStatus {
        app_configured: true,
        connected,
        account_id: account.as_ref().map(|user| user.id.clone()),
        account_name: account.as_ref().map(|user| user.username.clone()),
        expires_at: None,
        expires_in_sec: None,
        session_expired: session.reauth_required(),
        reauth_required: session.reauth_required(),
        scope: None,
        pending: state.is_pending(),
        blocking_reason,
        last_error: state.last_error(),
    }
}

fn close_web_auth_window(app: &tauri::AppHandle) {
    let outer = app.clone();
    let inner = app.clone();
    let (tx, rx) = mpsc::channel();
    let _ = outer.run_on_main_thread(move || {
        if let Some(window) = inner.get_webview_window(WEB_AUTH_WINDOW_LABEL) {
            let _ = window.close();
        }
        let _ = tx.send(());
    });
    let _ = rx.recv_timeout(Duration::from_millis(500));
}

fn read_web_auth_cookie(app: &tauri::AppHandle, url: &Url) -> Option<String> {
    let url = url.clone();
    let outer = app.clone();
    let inner = app.clone();
    let (tx, rx) = mpsc::channel();
    if outer
        .run_on_main_thread(move || {
            let result = inner
                .get_webview_window(WEB_AUTH_WINDOW_LABEL)
                .and_then(|window| window.cookies_for_url(url).ok())
                .and_then(|cookies| {
                    cookies
                        .into_iter()
                        .find(|cookie| cookie.name() == "oauth_token")
                        .map(|cookie| cookie.value().to_string())
                });
            let _ = tx.send(result);
        })
        .is_err()
    {
        return None;
    }
    rx.recv_timeout(Duration::from_millis(1500)).ok().flatten()
}

fn open_web_auth_window(app: &tauri::AppHandle) -> Result<(), String> {
    let outer = app.clone();
    let inner = app.clone();
    let (tx, rx) = mpsc::channel();
    outer.run_on_main_thread(move || {
        let result = (|| -> Result<(), String> {
            if let Some(existing) = inner.get_webview_window(WEB_AUTH_WINDOW_LABEL) {
                let _ = existing.close();
            }
            let url: Url = WEB_SIGNIN_URL
                .parse()
                .map_err(|_| "invalid SoundCloud sign-in URL".to_string())?;
            let data_dir = inner
                .path()
                .app_data_dir()
                .map_err(|_| "failed to resolve SoundCloud login data directory".to_string())?
                .join("soundcloud-web-auth-profile");
            std::fs::create_dir_all(&data_dir).map_err(|_| {
                "failed to create SoundCloud login data directory".to_string()
            })?;
            let window = WebviewWindowBuilder::new(
                &inner,
                WEB_AUTH_WINDOW_LABEL,
                WebviewUrl::External(url),
            )
            .title("KAY Music — SoundCloud login")
            .inner_size(1000.0, 760.0)
            .center()
            .data_directory(data_dir)
            .build()
            .map_err(|_| "failed to open isolated SoundCloud login window".to_string())?;
            let _ = window.set_focus();
            Ok(())
        })();
        let _ = tx.send(result);
    })
    .map_err(|_| "failed to schedule SoundCloud login window".to_string())?;
    rx.recv_timeout(Duration::from_secs(10))
        .map_err(|_| "SoundCloud login window did not respond".to_string())?
}

pub struct SoundCloudOAuthState {
    manager: Arc<SoundCloudSessionManager>,
    oauth: Arc<SoundCloudOAuthClient>,
    pending: Mutex<Option<PendingAuth>>,
    last_error: Mutex<Option<String>>,
    next_id: AtomicU64,
}

impl std::fmt::Debug for SoundCloudOAuthState {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("SoundCloudOAuthState")
            .field("pending", &self.is_pending())
            .finish()
    }
}

impl SoundCloudOAuthState {
    pub fn new(manager: Arc<SoundCloudSessionManager>) -> Result<Self, String> {
        let client = build_http_client().map_err(|error| error.to_string())?;
        let transport = Arc::new(ReqwestTransport::new(client));
        let oauth = Arc::new(SoundCloudOAuthClient::with_default_limiter(transport));
        Ok(Self::new_with_client(manager, oauth))
    }

    /// Shares the same OAuth client/limiter between the session manager
    /// refresher and the interactive authorization commands.
    pub fn new_with_client(
        manager: Arc<SoundCloudSessionManager>,
        oauth: Arc<SoundCloudOAuthClient>,
    ) -> Self {
        Self {
            manager,
            oauth,
            pending: Mutex::new(None),
            last_error: Mutex::new(None),
            next_id: AtomicU64::new(1),
        }
    }

    pub fn manager(&self) -> Arc<SoundCloudSessionManager> {
        Arc::clone(&self.manager)
    }

    pub fn oauth(&self) -> Arc<SoundCloudOAuthClient> {
        Arc::clone(&self.oauth)
    }

    pub fn is_pending(&self) -> bool {
        self.pending
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .is_some()
    }

    fn begin_pending(&self) -> Result<(u64, Arc<AtomicBool>), String> {
        let mut pending = self
            .pending
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if pending.is_some() {
            return Err("SoundCloud authorization is already in progress".to_string());
        }
        let id = self.next_id.fetch_add(1, Ordering::SeqCst);
        let cancel = Arc::new(AtomicBool::new(false));
        *pending = Some(PendingAuth {
            id,
            cancel: Arc::clone(&cancel),
        });
        Ok((id, cancel))
    }

    fn finish_pending(&self, id: u64) {
        let mut pending = self
            .pending
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if pending.as_ref().map(|entry| entry.id) == Some(id) {
            *pending = None;
        }
    }

    fn cancel_pending(&self) -> bool {
        let pending = self
            .pending
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some(entry) = pending.as_ref() {
            entry.cancel.store(true, Ordering::SeqCst);
            true
        } else {
            false
        }
    }

    fn last_error(&self) -> Option<String> {
        self.last_error
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone()
    }

    fn set_last_error(&self, error: Option<String>) {
        *self
            .last_error
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = error;
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SoundCloudAuthStatus {
    pub app_configured: bool,
    pub connected: bool,
    pub account_id: Option<String>,
    pub account_name: Option<String>,
    pub expires_at: Option<u64>,
    pub expires_in_sec: Option<u64>,
    pub session_expired: bool,
    #[serde(default)]
    pub reauth_required: bool,
    #[serde(default)]
    pub scope: Option<String>,
    pub pending: bool,
    pub blocking_reason: Option<String>,
    pub last_error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SoundCloudAuthEvent {
    pub status: SoundCloudAuthStatus,
    pub error: Option<String>,
}

fn load_app_credentials(
    manager: &SoundCloudSessionManager,
) -> Result<Option<SoundCloudAppCredentials>, SoundCloudError> {
    match manager.app_credentials() {
        Ok(Some(credentials)) => Ok(Some(credentials)),
        Ok(None) => SoundCloudAppCredentials::from_env(),
        Err(error) => match SoundCloudAppCredentials::from_env() {
            Ok(Some(credentials)) => Ok(Some(credentials)),
            _ => Err(error),
        },
    }
}

fn build_auth_status(state: &SoundCloudOAuthState) -> SoundCloudAuthStatus {
    let app_configured = load_app_credentials(&state.manager)
        .map(|credentials| credentials.is_some())
        .unwrap_or(false);
    let session_status = state
        .manager
        .session_status()
        .unwrap_or_else(|_| SoundCloudSessionStatus::missing());
    let connected = session_status.present && session_status.valid;
    let blocking_reason = if connected {
        None
    } else if session_status.reauth_required {
        Some("oauth_reauth_required".to_string())
    } else if session_status.expired {
        Some("oauth_session_expired".to_string())
    } else {
        Some("official_oauth_required".to_string())
    };
    SoundCloudAuthStatus {
        app_configured,
        connected,
        account_id: session_status.account_id,
        account_name: session_status.account_name,
        expires_at: session_status.expires_at,
        expires_in_sec: session_status.expires_in_sec,
        session_expired: session_status.expired,
        reauth_required: session_status.reauth_required,
        scope: session_status.scope,
        pending: state.is_pending(),
        blocking_reason,
        last_error: state.last_error(),
    }
}

fn provider_from_state(app: &tauri::AppHandle) -> Result<Arc<SoundCloudProvider>, String> {
    app.try_state::<Arc<SoundCloudProvider>>()
        .map(|state| state.inner().clone())
        .ok_or_else(|| "SoundCloud provider is unavailable".to_string())
}

/// Safe capability/status projection for the SoundCloud source panel.
/// Extended with dynamic authorization fields; existing fields stay compatible.
#[tauri::command]
pub fn soundcloud_provider_status(
    app: tauri::AppHandle,
) -> Result<SoundCloudProviderStatus, String> {
    Ok(provider_from_state(&app)?.status())
}

/// Read-only search over SoundCloud catalog. Never accepts credentials,
/// URLs or stream parameters; no results are mixed with VK/local sources.
#[tauri::command]
pub async fn soundcloud_provider_search(
    app: tauri::AppHandle,
    kind: String,
    query: String,
    offset: Option<u32>,
    limit: Option<u32>,
) -> Result<SoundCloudSearchPage, String> {
    let kind = SoundCloudSearchKind::parse(&kind).map_err(|error| error.to_string())?;
    let provider = provider_from_state(&app)?;
    provider
        .search(
            kind,
            &query,
            offset.unwrap_or(0),
            limit.unwrap_or(DEFAULT_SEARCH_LIMIT),
        )
        .await
        .map_err(|error| error.to_string())
}

/// Safe auth status (no tokens/client_secret). Verifies a restored web token
/// against `/me` once per process before reporting connected.
#[tauri::command]
pub async fn soundcloud_auth_status(app: tauri::AppHandle) -> Result<SoundCloudAuthStatus, String> {
    let state = app.state::<SoundCloudWebAuthState>();
    if state.session.has_token()
        && state.session.account().is_none()
        && !state.is_pending()
        && !state.session.reauth_required()
    {
        match state.session.verify().await {
            Ok(_) => state.set_last_error(None),
            Err(error) => state.set_last_error(Some(error.to_string())),
        }
    }
    Ok(build_web_auth_status(&state))
}

/// Opens the isolated ephemeral WebView for manual SoundCloud sign-in.
/// Only `oauth_token` is extracted in Rust and stored in Secret Service.
#[tauri::command]
pub async fn soundcloud_web_connect(
    app: tauri::AppHandle,
) -> Result<SoundCloudAuthStatus, String> {
    let state = app.state::<SoundCloudWebAuthState>();
    let (pending_id, cancel) = state.begin_pending()?;
    state.set_last_error(None);
    if let Err(error) = open_web_auth_window(&app) {
        state.finish_pending(pending_id);
        return Err(error);
    }
    let session = state.session();
    let app_handle = app.clone();
    tauri::async_runtime::spawn(async move {
        let url: Url = match WEB_SIGNIN_URL.parse() {
            Ok(url) => url,
            Err(_) => return,
        };
        let started = std::time::Instant::now();
        loop {
            if cancel.load(Ordering::SeqCst) {
                close_web_auth_window(&app_handle);
                let state = app_handle.state::<SoundCloudWebAuthState>();
                state.set_last_error(Some("SoundCloud authorization was cancelled".to_string()));
                state.finish_pending(pending_id);
                let _ = app_handle.emit(
                    SOUNDCLOUD_AUTH_EVENT,
                    SoundCloudAuthEvent {
                        status: build_web_auth_status(&state),
                        error: Some("SoundCloud authorization was cancelled".to_string()),
                    },
                );
                return;
            }
            if started.elapsed() > Duration::from_secs(600) {
                close_web_auth_window(&app_handle);
                let state = app_handle.state::<SoundCloudWebAuthState>();
                state.set_last_error(Some("SoundCloud authorization timed out".to_string()));
                state.finish_pending(pending_id);
                let _ = app_handle.emit(
                    SOUNDCLOUD_AUTH_EVENT,
                    SoundCloudAuthEvent {
                        status: build_web_auth_status(&state),
                        error: Some("SoundCloud authorization timed out".to_string()),
                    },
                );
                return;
            }
            let window_open = {
                let outer = app_handle.clone();
                let inner = app_handle.clone();
                let (tx, rx) = mpsc::channel();
                let _ = outer.run_on_main_thread(move || {
                    let _ = tx.send(inner.get_webview_window(WEB_AUTH_WINDOW_LABEL).is_some());
                });
                rx.recv_timeout(Duration::from_millis(1000)).unwrap_or(false)
            };
            if !window_open {
                let state = app_handle.state::<SoundCloudWebAuthState>();
                if !state.session.is_connected() && !state.session.reauth_required() {
                    state.set_last_error(Some(
                        "SoundCloud login window was closed before authorization completed"
                            .to_string(),
                    ));
                }
                state.finish_pending(pending_id);
                let _ = app_handle.emit(
                    SOUNDCLOUD_AUTH_EVENT,
                    SoundCloudAuthEvent {
                        status: build_web_auth_status(&state),
                        error: state.last_error(),
                    },
                );
                return;
            }
            if let Some(token) = read_web_auth_cookie(&app_handle, &url) {
                if !token.trim().is_empty() {
                    let result = session.store_token(&token).and_then(|_| Ok(()));
                    if let Err(error) = result {
                        close_web_auth_window(&app_handle);
                        let state = app_handle.state::<SoundCloudWebAuthState>();
                        state.set_last_error(Some(error.to_string()));
                        state.finish_pending(pending_id);
                        let _ = app_handle.emit(
                            SOUNDCLOUD_AUTH_EVENT,
                            SoundCloudAuthEvent {
                                status: build_web_auth_status(&state),
                                error: Some(error.to_string()),
                            },
                        );
                        return;
                    }
                    let verified = session.verify().await;
                    let error = verified.err().map(|error| error.to_string());
                    close_web_auth_window(&app_handle);
                    let state = app_handle.state::<SoundCloudWebAuthState>();
                    state.set_last_error(error.clone());
                    state.finish_pending(pending_id);
                    let _ = app_handle.emit(
                        SOUNDCLOUD_AUTH_EVENT,
                        SoundCloudAuthEvent {
                            status: build_web_auth_status(&state),
                            error,
                        },
                    );
                    return;
                }
            }
            tauri::async_runtime::spawn_blocking(|| std::thread::sleep(Duration::from_millis(500))).await.ok();
        }
    });
    Ok(build_web_auth_status(&state))
}

#[tauri::command]
pub fn soundcloud_web_cancel(app: tauri::AppHandle) -> Result<SoundCloudAuthStatus, String> {
    let state = app.state::<SoundCloudWebAuthState>();
    state.cancel_pending();
    close_web_auth_window(&app);
    Ok(build_web_auth_status(&state))
}

#[tauri::command]
pub async fn soundcloud_library_page(
    app: tauri::AppHandle,
    section: String,
    offset: Option<u32>,
    limit: Option<u32>,
) -> Result<crate::soundcloud::web_api::SoundCloudLibraryPage, String> {
    let parsed = SoundCloudLibrarySection::parse(&section).map_err(|error| error.to_string())?;
    let provider = provider_from_state(&app)?;
    provider
        .library_page(parsed, offset.unwrap_or(0), limit.unwrap_or(25))
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn soundcloud_playlist_get(
    app: tauri::AppHandle,
    playlist_id: String,
) -> Result<crate::soundcloud::models::SoundCloudPlaylist, String> {
    let provider = provider_from_state(&app)?;
    provider
        .playlist(&playlist_id)
        .await
        .map_err(|error| error.to_string())
}

/// Starts OAuth 2.1 PKCE authorization: binds the loopback callback server,
/// opens the system browser, and completes token exchange in the background.
#[tauri::command]
pub async fn soundcloud_auth_start(app: tauri::AppHandle) -> Result<SoundCloudAuthStatus, String> {
    let state = app.state::<SoundCloudOAuthState>();
    let credentials = load_app_credentials(&state.manager)
        .map_err(|error| error.to_string())?
        .ok_or_else(|| SoundCloudError::NotConfigured.to_string())?;
    let redirect_uri = credentials
        .redirect_uri
        .clone()
        .ok_or_else(|| SoundCloudError::InvalidCredentials.to_string())?;
    let (pending_id, cancel) = state.begin_pending()?;
    state.set_last_error(None);

    let server = match LoopbackCallbackServer::bind(&redirect_uri) {
        Ok(server) => server,
        Err(error) => {
            state.finish_pending(pending_id);
            return Err(error.to_string());
        }
    };
    let flow = match OAuthFlow::start(server.redirect_uri()) {
        Ok(flow) => flow,
        Err(error) => {
            state.finish_pending(pending_id);
            return Err(error.to_string());
        }
    };
    let auth_url = match flow.authorize_url(&credentials.client_id) {
        Ok(url) => url,
        Err(error) => {
            state.finish_pending(pending_id);
            return Err(error.to_string());
        }
    };
    if app.opener().open_url(auth_url, None::<&str>).is_err() {
        state.finish_pending(pending_id);
        return Err("failed to open browser for SoundCloud authorization".to_string());
    }

    let manager = state.manager();
    let oauth = state.oauth();
    let app_handle = app.clone();
    tauri::async_runtime::spawn(async move {
        let expected_state = flow.pkce().state().to_string();
        let cancellation = Arc::clone(&cancel);
        let callback = tauri::async_runtime::spawn_blocking(move || {
            server.wait_for_callback(&expected_state, DEFAULT_OAUTH_TIMEOUT, &cancellation)
        })
        .await;
        let result = match callback {
            Ok(Ok(outcome)) => match flow.consume_outcome(outcome) {
                Ok(grant) => {
                    complete_authorization(
                        &oauth,
                        &manager,
                        &credentials,
                        grant,
                        current_unix_time(),
                    )
                    .await
                }
                Err(error) => Err(error),
            },
            Ok(Err(error)) => Err(error),
            Err(_) => Err(SoundCloudError::OAuthCallbackServerFailed),
        };
        let error = result.err().map(|error| error.to_string());
        let state = app_handle.state::<SoundCloudOAuthState>();
        state.set_last_error(error.clone());
        state.finish_pending(pending_id);
        let status = build_auth_status(&state);
        let _ = app_handle.emit(
            SOUNDCLOUD_AUTH_EVENT,
            SoundCloudAuthEvent { status, error },
        );
    });

    Ok(build_auth_status(&state))
}

/// Cancels a pending authorization attempt (callback listener sees the flag).
#[tauri::command]
pub fn soundcloud_auth_cancel(app: tauri::AppHandle) -> Result<SoundCloudAuthStatus, String> {
    let state = app.state::<SoundCloudOAuthState>();
    state.cancel_pending();
    Ok(build_auth_status(&state))
}

/// Disconnects SoundCloud: revokes the app token via `POST /disconnect`, then
/// clears only the local SoundCloud session. KAY user data, local music and
/// VK data are never touched.
#[tauri::command]
pub async fn soundcloud_disconnect(app: tauri::AppHandle) -> Result<SoundCloudAuthStatus, String> {
    let state = app.state::<SoundCloudWebAuthState>();
    state.cancel_pending();
    close_web_auth_window(&app);
    let result = state.session.clear();
    let mut message = result.err().map(|error| error.to_string());
    if message.is_none() {
        message = None;
    }
    state.set_last_error(message.clone());
    let status = build_web_auth_status(&state);
    let _ = app.emit(
        SOUNDCLOUD_AUTH_EVENT,
        SoundCloudAuthEvent {
            status: status.clone(),
            error: message,
        },
    );
    if let Some(error) = status.last_error.clone() {
        return Err(error);
    }
    Ok(status)
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SoundCloudMutationResult {
    pub ok: bool,
    pub track_id: Option<String>,
    pub user_id: Option<String>,
    pub playlist_id: Option<String>,
    pub message: Option<String>,
}

#[tauri::command]
pub async fn soundcloud_track_like(
    app: tauri::AppHandle,
    track_id: String,
    liked: bool,
) -> Result<SoundCloudMutationResult, String> {
    let provider = provider_from_state(&app)?;
    provider
        .set_track_like(&track_id, liked)
        .await
        .map_err(|error| error.to_string())?;
    Ok(SoundCloudMutationResult {
        ok: true,
        track_id: Some(track_id),
        user_id: None,
        playlist_id: None,
        message: None,
    })
}

#[tauri::command]
pub async fn soundcloud_follow(
    app: tauri::AppHandle,
    user_id: String,
    following: bool,
) -> Result<SoundCloudMutationResult, String> {
    let provider = provider_from_state(&app)?;
    provider
        .set_following(&user_id, following)
        .await
        .map_err(|error| error.to_string())?;
    Ok(SoundCloudMutationResult {
        ok: true,
        track_id: None,
        user_id: Some(user_id),
        playlist_id: None,
        message: None,
    })
}

#[tauri::command]
pub async fn soundcloud_playlist_delete(
    app: tauri::AppHandle,
    playlist_id: String,
) -> Result<SoundCloudMutationResult, String> {
    let provider = provider_from_state(&app)?;
    provider
        .delete_playlist(&playlist_id)
        .await
        .map_err(|error| error.to_string())?;
    Ok(SoundCloudMutationResult {
        ok: true,
        track_id: None,
        user_id: None,
        playlist_id: Some(playlist_id),
        message: None,
    })
}
