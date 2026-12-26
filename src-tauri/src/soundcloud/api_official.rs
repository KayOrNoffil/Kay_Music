//! Official SoundCloud API backend (`https://api.soundcloud.com`).
//!
//! SC-01 defines the adapter and request/response handling. OAuth 2.1 + PKCE
//! and Secret Service storage are SC-02 deliverables; until then the default
//! production session is `NoSession`, so every call returns `NotConfigured`
//! before any network request.

use std::sync::Arc;

use async_trait::async_trait;
use reqwest::Url;

use crate::soundcloud::api::{SearchRequest, SoundCloudApi, normalize_search_request};
use crate::soundcloud::error::SoundCloudError;
use crate::soundcloud::http::{
    OFFICIAL_API_HOST, RateLimiter, SoundCloudClient, SoundCloudEndpoints, SoundCloudTransport,
    validate_api_url,
};
use crate::soundcloud::models::{
    SoundCloudBackendKind, SoundCloudCapabilities, SoundCloudSearchKind, SoundCloudSearchPage,
    parse_search_page,
};
use crate::soundcloud::session::SoundCloudSessionProvider;

pub struct OfficialApi {
    client: SoundCloudClient,
    endpoints: SoundCloudEndpoints,
    session: Arc<dyn SoundCloudSessionProvider>,
}

impl std::fmt::Debug for OfficialApi {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("OfficialApi")
            .field("endpoints", &self.endpoints)
            .field("session", &"[redacted]")
            .finish()
    }
}

impl OfficialApi {
    pub fn new(
        endpoints: SoundCloudEndpoints,
        transport: Arc<dyn SoundCloudTransport>,
        session: Arc<dyn SoundCloudSessionProvider>,
        limiter: RateLimiter,
    ) -> Result<Self, SoundCloudError> {
        endpoints.validate()?;
        Ok(Self {
            client: SoundCloudClient::new(transport, limiter),
            endpoints,
            session,
        })
    }

    pub fn with_default_limiter(
        endpoints: SoundCloudEndpoints,
        transport: Arc<dyn SoundCloudTransport>,
        session: Arc<dyn SoundCloudSessionProvider>,
    ) -> Result<Self, SoundCloudError> {
        Self::new(
            endpoints,
            transport,
            session,
            RateLimiter::new(Default::default()),
        )
    }

    fn search_url(&self, request: &SearchRequest) -> Result<Url, SoundCloudError> {
        let path = match request.kind {
            SoundCloudSearchKind::Tracks => "/tracks",
            SoundCloudSearchKind::Users => "/users",
            SoundCloudSearchKind::Playlists => "/playlists",
            SoundCloudSearchKind::Albums => return Err(SoundCloudError::Unsupported),
        };
        let base = self.endpoints.official_api_base.trim_end_matches('/');
        let mut url = Url::parse(&format!("{base}{path}"))
            .map_err(|_| SoundCloudError::InvalidUrl)?;
        {
            let mut pairs = url.query_pairs_mut();
            pairs.append_pair("q", &request.query);
            pairs.append_pair("limit", &request.limit.to_string());
            pairs.append_pair("offset", &request.offset.to_string());
            pairs.append_pair("linked_partitioning", "true");
        }
        validate_api_url(url.as_str(), OFFICIAL_API_HOST)?;
        Ok(url)
    }
}

#[async_trait]
impl SoundCloudApi for OfficialApi {
    fn backend_kind(&self) -> SoundCloudBackendKind {
        SoundCloudBackendKind::Official
    }

    fn capabilities(&self) -> SoundCloudCapabilities {
        SoundCloudCapabilities::official()
    }

    async fn search(&self, request: &SearchRequest) -> Result<SoundCloudSearchPage, SoundCloudError> {
        if request.query.trim().is_empty() {
            return Err(SoundCloudError::EmptyQuery);
        }
        if request.kind == SoundCloudSearchKind::Albums {
            return Err(SoundCloudError::Unsupported);
        }
        let token = self.session.access_token().await?;
        if token.trim().is_empty() {
            return Err(SoundCloudError::NotConnected);
        }
        let url = self.search_url(request)?;
        let build_headers = |token: &str| {
            vec![
                ("Accept".to_string(), "application/json".to_string()),
                ("Authorization".to_string(), format!("OAuth {token}")),
            ]
        };
        let value = match self
            .client
            .get_json(url.as_str(), &build_headers(&token))
            .await
        {
            Ok(value) => value,
            Err(SoundCloudError::AuthorizationFailed) => {
                // One forced refresh + one retry; a second 401 is returned.
                let refreshed = self.session.force_refresh_access_token(&token).await?;
                if refreshed.trim().is_empty() {
                    return Err(SoundCloudError::AuthorizationFailed);
                }
                self.client
                    .get_json(url.as_str(), &build_headers(&refreshed))
                    .await?
            }
            Err(error) => return Err(error),
        };
        parse_search_page(
            request.kind,
            &value,
            &request.query,
            request.offset,
            request.limit,
            SoundCloudBackendKind::Official,
        )
    }
}

/// Convenience for callers that start from raw arguments.
pub async fn search_official(
    api: &OfficialApi,
    kind: SoundCloudSearchKind,
    query: &str,
    offset: u32,
    limit: u32,
) -> Result<SoundCloudSearchPage, SoundCloudError> {
    let request = normalize_search_request(kind, query, offset, limit)?;
    api.search(&request).await
}
