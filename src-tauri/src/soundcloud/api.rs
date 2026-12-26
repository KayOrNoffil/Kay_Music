//! Backend-agnostic SoundCloud catalog API contract.
//!
//! Official and unofficial implementations are separate types behind this
//! trait; tests inject a mock implementation without touching the network.

use async_trait::async_trait;

use crate::soundcloud::error::SoundCloudError;
use crate::soundcloud::models::{
    SoundCloudBackendKind, SoundCloudCapabilities, SoundCloudSearchKind, SoundCloudSearchPage,
};

pub const DEFAULT_SEARCH_LIMIT: u32 = 25;
pub const MAX_SEARCH_LIMIT: u32 = 200;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SearchRequest {
    pub kind: SoundCloudSearchKind,
    pub query: String,
    pub offset: u32,
    pub limit: u32,
}

/// Trims the query, rejects an empty query before any network call and clamps
/// pagination parameters to safe bounds.
pub fn normalize_search_request(
    kind: SoundCloudSearchKind,
    query: &str,
    offset: u32,
    limit: u32,
) -> Result<SearchRequest, SoundCloudError> {
    let query = query.trim();
    if query.is_empty() {
        return Err(SoundCloudError::EmptyQuery);
    }
    let limit = if limit == 0 {
        DEFAULT_SEARCH_LIMIT
    } else {
        limit.min(MAX_SEARCH_LIMIT)
    };
    Ok(SearchRequest {
        kind,
        query: query.to_string(),
        offset,
        limit,
    })
}

#[async_trait]
pub trait SoundCloudApi: Send + Sync {
    fn backend_kind(&self) -> SoundCloudBackendKind;
    fn capabilities(&self) -> SoundCloudCapabilities;
    async fn search(&self, request: &SearchRequest) -> Result<SoundCloudSearchPage, SoundCloudError>;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_query_and_limits() {
        assert_eq!(
            normalize_search_request(SoundCloudSearchKind::Tracks, "   ", 0, 25),
            Err(SoundCloudError::EmptyQuery)
        );
        let request =
            normalize_search_request(SoundCloudSearchKind::Tracks, "  lofi  ", 10, 0).unwrap();
        assert_eq!(request.query, "lofi");
        assert_eq!(request.offset, 10);
        assert_eq!(request.limit, DEFAULT_SEARCH_LIMIT);
        let clamped =
            normalize_search_request(SoundCloudSearchKind::Tracks, "lofi", 0, 9999).unwrap();
        assert_eq!(clamped.limit, MAX_SEARCH_LIMIT);
    }
}
