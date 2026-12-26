//! Unofficial SoundCloud web API v2 backend (`https://api-v2.soundcloud.com`).
//!
//! This adapter exists to keep official and unofficial access separated at the
//! architecture level. It NEVER discovers or scrapes a web-player client id:
//! it requires an explicit `ClientIdSource`. The default source is unavailable,
//! and the production provider does not construct this backend because the
//! admissibility of using SoundCloud's web client id is not confirmed.

use std::sync::Arc;

use async_trait::async_trait;
use reqwest::Url;

use crate::soundcloud::api::{SearchRequest, SoundCloudApi};
use crate::soundcloud::client_id::ClientIdSource;
use crate::soundcloud::error::SoundCloudError;
use crate::soundcloud::http::{
    RateLimiter, SoundCloudClient, SoundCloudEndpoints, SoundCloudTransport, WEB_API_HOST,
    validate_api_url,
};
use crate::soundcloud::models::{
    SoundCloudBackendKind, SoundCloudCapabilities, SoundCloudSearchKind, SoundCloudSearchPage,
    parse_search_page,
};

pub struct WebApiV2 {
    client: SoundCloudClient,
    endpoints: SoundCloudEndpoints,
    client_id: Arc<dyn ClientIdSource>,
}

impl std::fmt::Debug for WebApiV2 {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("WebApiV2")
            .field("endpoints", &self.endpoints)
            .field("client_id", &"[redacted]")
            .finish()
    }
}

impl WebApiV2 {
    pub fn new(
        endpoints: SoundCloudEndpoints,
        transport: Arc<dyn SoundCloudTransport>,
        client_id: Arc<dyn ClientIdSource>,
        limiter: RateLimiter,
    ) -> Result<Self, SoundCloudError> {
        endpoints.validate()?;
        Ok(Self {
            client: SoundCloudClient::new(transport, limiter),
            endpoints,
            client_id,
        })
    }

    pub fn with_default_limiter(
        endpoints: SoundCloudEndpoints,
        transport: Arc<dyn SoundCloudTransport>,
        client_id: Arc<dyn ClientIdSource>,
    ) -> Result<Self, SoundCloudError> {
        Self::new(
            endpoints,
            transport,
            client_id,
            RateLimiter::new(Default::default()),
        )
    }

    fn search_url(&self, request: &SearchRequest, client_id: &str) -> Result<Url, SoundCloudError> {
        let path = match request.kind {
            SoundCloudSearchKind::Tracks => "/search/tracks",
            SoundCloudSearchKind::Users => "/search/users",
            SoundCloudSearchKind::Playlists => "/search/playlists",
            SoundCloudSearchKind::Albums => "/search/albums",
        };
        let base = self.endpoints.web_api_base.trim_end_matches('/');
        let mut url = Url::parse(&format!("{base}{path}"))
            .map_err(|_| SoundCloudError::InvalidUrl)?;
        {
            let mut pairs = url.query_pairs_mut();
            pairs.append_pair("q", &request.query);
            pairs.append_pair("limit", &request.limit.to_string());
            pairs.append_pair("offset", &request.offset.to_string());
            pairs.append_pair("client_id", client_id);
        }
        validate_api_url(url.as_str(), WEB_API_HOST)?;
        Ok(url)
    }
}

#[async_trait]
impl SoundCloudApi for WebApiV2 {
    fn backend_kind(&self) -> SoundCloudBackendKind {
        SoundCloudBackendKind::Unofficial
    }

    fn capabilities(&self) -> SoundCloudCapabilities {
        SoundCloudCapabilities::web_v2()
    }

    async fn search(&self, request: &SearchRequest) -> Result<SoundCloudSearchPage, SoundCloudError> {
        if request.query.trim().is_empty() {
            return Err(SoundCloudError::EmptyQuery);
        }
        let client_id = self.client_id.client_id()?;
        let url = self.search_url(request, &client_id)?;
        let headers = vec![("Accept".to_string(), "application/json".to_string())];
        let value = self.client.get_json(url.as_str(), &headers).await?;
        parse_search_page(
            request.kind,
            &value,
            &request.query,
            request.offset,
            request.limit,
            SoundCloudBackendKind::Unofficial,
        )
    }
}
