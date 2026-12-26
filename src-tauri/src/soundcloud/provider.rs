//! Isolated SoundCloud provider entry point.
//!
//! Production (`from_runtime`) uses only the official backend with the
//! placeholder `NoSession` until SC-02 implements OAuth. The unofficial web
//! backend is never constructed implicitly; it requires an explicit
//! `ClientIdSource` and remains disabled in the user-facing scenario until its
//! admissibility is confirmed.

use std::sync::Arc;

use serde::{Deserialize, Serialize};

use crate::soundcloud::api::{SearchRequest, SoundCloudApi, normalize_search_request};
use crate::soundcloud::api_official::OfficialApi;
use crate::soundcloud::api_v2::WebApiV2;
use crate::soundcloud::client_id::{ClientIdSource, UnavailableClientId};
use crate::soundcloud::error::SoundCloudError;
use crate::soundcloud::http::{
    RateLimiter, ReqwestTransport, SoundCloudEndpoints, build_http_client,
};
use crate::soundcloud::oauth::SoundCloudOAuthClient;
use crate::soundcloud::web_api::{
    ResolvedSoundCloudStream, SoundCloudLibraryPage, SoundCloudLibrarySection, WebApiRuntime,
};
use crate::soundcloud::web_session::WebSession;
use crate::soundcloud::models::{
    SoundCloudBackendKind, SoundCloudCapabilities, SoundCloudSearchKind, SoundCloudSearchPage,
};
use crate::soundcloud::session::{
    SoundCloudSessionManager, SoundCloudSessionProvider, SoundCloudSessionStatus,
};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SoundCloudProviderStatus {
    pub backend: Option<SoundCloudBackendKind>,
    pub official_configured: bool,
    pub connected: bool,
    pub unofficial_enabled: bool,
    pub capabilities: SoundCloudCapabilities,
    /// Stable machine-readable code for the UI (no secrets/URLs).
    pub blocking_reason: Option<String>,
    /// Safe account projection (never tokens).
    #[serde(default)]
    pub account_id: Option<String>,
    #[serde(default)]
    pub account_name: Option<String>,
    #[serde(default)]
    pub session_expired: bool,
    #[serde(default)]
    pub token_expires_in_sec: Option<u64>,
    #[serde(default)]
    pub reauth_required: bool,
}

pub struct SoundCloudProvider {
    api: Arc<dyn SoundCloudApi>,
    session: Option<Arc<SoundCloudSessionManager>>,
    web_session: Option<Arc<WebSession>>,
    web_api: Option<Arc<WebApiRuntime>>,
    fixed_status: Option<SoundCloudProviderStatus>,
}

impl std::fmt::Debug for SoundCloudProvider {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("SoundCloudProvider")
            .field("status", &self.status())
            .finish()
    }
}

impl SoundCloudProvider {
    /// Explicit API injection for tests and future wiring.
    pub fn with_api(api: Arc<dyn SoundCloudApi>) -> Self {
        let backend = api.backend_kind();
        let capabilities = api.capabilities();
        let status = match backend {
            SoundCloudBackendKind::Official => SoundCloudProviderStatus {
                backend: Some(backend),
                official_configured: true,
                connected: true,
                unofficial_enabled: false,
                capabilities,
                blocking_reason: None,
                account_id: None,
                account_name: None,
                session_expired: false,
                token_expires_in_sec: None,
                reauth_required: false,
            },
            SoundCloudBackendKind::Unofficial => SoundCloudProviderStatus {
                backend: Some(backend),
                official_configured: false,
                connected: false,
                unofficial_enabled: true,
                capabilities,
                blocking_reason: Some("admissibility_unconfirmed".to_string()),
                account_id: None,
                account_name: None,
                session_expired: false,
                token_expires_in_sec: None,
                reauth_required: false,
            },
        };
        Self {
            api,
            session: None,
            web_session: None,
            web_api: None,
            fixed_status: Some(status),
        }
    }

    /// Production provider: official API adapter backed by the local
    /// `SoundCloudSessionManager`. Construction performs no Secret Service
    /// calls and no network requests; status is computed dynamically.
    pub fn from_runtime() -> Result<Self, SoundCloudError> {
        let transport = Arc::new(ReqwestTransport::new(build_http_client()?));
        let oauth = Arc::new(SoundCloudOAuthClient::with_default_limiter(transport));
        let session = Arc::new(SoundCloudSessionManager::from_secret_service_with_refresher(oauth));
        Self::from_session(session)
    }

    /// Builds the runtime provider with an explicit session manager (used by
    /// lib.rs setup and tests).
    pub fn from_session(session: Arc<SoundCloudSessionManager>) -> Result<Self, SoundCloudError> {
        let endpoints = SoundCloudEndpoints::default();
        let transport = Arc::new(ReqwestTransport::new(build_http_client()?));
        let session_provider: Arc<dyn SoundCloudSessionProvider> = session.clone();
        let api = Arc::new(OfficialApi::with_default_limiter(
            endpoints,
            transport,
            session_provider,
        )?);
        Ok(Self {
            api,
            session: Some(session),
            web_session: None,
            web_api: None,
            fixed_status: None,
        })
    }

    /// Production provider backed by the secure WebView session and web API v2.
    pub fn from_web_session(session: Arc<WebSession>) -> Result<Self, SoundCloudError> {
        let api_runtime = Arc::new(WebApiRuntime::new(session.clone())?);
        let api: Arc<dyn SoundCloudApi> = api_runtime.clone();
        Ok(Self {
            api,
            session: None,
            web_session: Some(session),
            web_api: Some(api_runtime),
            fixed_status: None,
        })
    }

    pub fn web_session(&self) -> Option<Arc<WebSession>> {
        self.web_session.clone()
    }

    pub async fn resolve_stream(
        &self,
        track_id: &str,
    ) -> Result<ResolvedSoundCloudStream, SoundCloudError> {
        self.web_api
            .as_ref()
            .ok_or(SoundCloudError::Unsupported)?
            .resolve_stream(track_id)
            .await
    }

    pub async fn library_page(
        &self,
        section: SoundCloudLibrarySection,
        offset: u32,
        limit: u32,
    ) -> Result<SoundCloudLibraryPage, SoundCloudError> {
        self.web_api
            .as_ref()
            .ok_or(SoundCloudError::Unsupported)?
            .library_page(section, offset, limit)
            .await
    }

    pub async fn playlist(
        &self,
        playlist_id: &str,
    ) -> Result<crate::soundcloud::models::SoundCloudPlaylist, SoundCloudError> {
        self.web_api
            .as_ref()
            .ok_or(SoundCloudError::Unsupported)?
            .playlist(playlist_id)
            .await
    }

    pub async fn set_track_like(&self, track_id: &str, liked: bool) -> Result<(), SoundCloudError> {
        self.web_api
            .as_ref()
            .ok_or(SoundCloudError::Unsupported)?
            .set_track_like(track_id, liked)
            .await
    }

    pub async fn set_following(&self, user_id: &str, following: bool) -> Result<(), SoundCloudError> {
        self.web_api
            .as_ref()
            .ok_or(SoundCloudError::Unsupported)?
            .set_following(user_id, following)
            .await
    }

    pub async fn delete_playlist(&self, playlist_id: &str) -> Result<(), SoundCloudError> {
        self.web_api
            .as_ref()
            .ok_or(SoundCloudError::Unsupported)?
            .delete_playlist(playlist_id)
            .await
    }

    pub async fn verify_web_session(&self) -> Result<crate::soundcloud::models::SoundCloudUser, SoundCloudError> {
        self.web_api
            .as_ref()
            .ok_or(SoundCloudError::Unsupported)?
            .me()
            .await
    }

    pub fn session_manager(&self) -> Option<Arc<SoundCloudSessionManager>> {
        self.session.clone()
    }

    /// Explicit unofficial backend construction. Intended for tests and for a
    /// future explicitly approved client-id source; never enabled by default.
    pub fn web_v2(client_id: Arc<dyn ClientIdSource>) -> Result<Self, SoundCloudError> {
        let endpoints = SoundCloudEndpoints::default();
        let transport = Arc::new(ReqwestTransport::new(build_http_client()?));
        let api = Arc::new(WebApiV2::with_default_limiter(
            endpoints,
            transport,
            client_id,
        )?);
        Ok(Self::with_api(api))
    }

    pub fn web_v2_unconfigured() -> Result<Self, SoundCloudError> {
        Self::web_v2(Arc::new(UnavailableClientId))
    }

    /// Constructor with explicit transports/endpoints; used by SC-03 command
    /// wiring and tests without real network access.
    pub fn official_with(
        endpoints: SoundCloudEndpoints,
        transport: Arc<dyn crate::soundcloud::http::SoundCloudTransport>,
        session: Arc<dyn SoundCloudSessionProvider>,
        limiter: RateLimiter,
    ) -> Result<Self, SoundCloudError> {
        let configured = session.is_configured();
        let connected = session.is_connected();
        let api = Arc::new(OfficialApi::new(endpoints, transport, session, limiter)?);
        let capabilities = api.capabilities();
        Ok(Self {
            api,
            session: None,
            web_session: None,
            web_api: None,
            fixed_status: Some(SoundCloudProviderStatus {
                backend: Some(SoundCloudBackendKind::Official),
                official_configured: configured,
                connected,
                unofficial_enabled: false,
                capabilities,
                blocking_reason: (!connected).then(|| "official_oauth_required".to_string()),
                account_id: None,
                account_name: None,
                session_expired: false,
                token_expires_in_sec: None,
                reauth_required: false,
            }),
        })
    }

    pub fn status(&self) -> SoundCloudProviderStatus {
        if let Some(session) = &self.web_session {
            let account = session.account();
            let connected = session.is_connected();
            let blocking_reason = if connected {
                None
            } else if session.reauth_required() {
                Some("webview_reauth_required".to_string())
            } else {
                Some("webview_auth_required".to_string())
            };
            return SoundCloudProviderStatus {
                backend: Some(SoundCloudBackendKind::Unofficial),
                official_configured: false,
                connected,
                unofficial_enabled: true,
                capabilities: self.api.capabilities(),
                blocking_reason,
                account_id: account.as_ref().map(|user| user.id.clone()),
                account_name: account.as_ref().map(|user| user.username.clone()),
                session_expired: session.reauth_required(),
                token_expires_in_sec: None,
                reauth_required: session.reauth_required(),
            };
        }
        if let Some(session) = &self.session {
            let app_configured = session.app_configured().unwrap_or(false);
            let session_status = session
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
            return SoundCloudProviderStatus {
                backend: Some(self.api.backend_kind()),
                official_configured: app_configured,
                connected,
                unofficial_enabled: false,
                capabilities: self.api.capabilities(),
                blocking_reason,
                account_id: session_status.account_id,
                account_name: session_status.account_name,
                session_expired: session_status.expired,
                token_expires_in_sec: session_status.expires_in_sec,
                reauth_required: session_status.reauth_required,
            };
        }
        self.fixed_status.clone().unwrap_or_else(|| SoundCloudProviderStatus {
            backend: Some(self.api.backend_kind()),
            official_configured: false,
            connected: false,
            unofficial_enabled: false,
            capabilities: self.api.capabilities(),
            blocking_reason: Some("official_oauth_required".to_string()),
            account_id: None,
            account_name: None,
            session_expired: false,
            token_expires_in_sec: None,
            reauth_required: false,
        })
    }

    pub fn capabilities(&self) -> SoundCloudCapabilities {
        self.api.capabilities()
    }

    pub async fn search(
        &self,
        kind: SoundCloudSearchKind,
        query: &str,
        offset: u32,
        limit: u32,
    ) -> Result<SoundCloudSearchPage, SoundCloudError> {
        let request: SearchRequest = normalize_search_request(kind, query, offset, limit)?;
        self.api.search(&request).await
    }
}
