//! Read-only VK provider (VK-WEB-03.1).
//!
//! Architecture:
//!   * `session` — reads cookies from the Linux Secret Service entries created
//!     by the VK-WEB-02 Connect Flow and exchanges them for a short-lived
//!     `web_token` (cached in memory, refreshed before expiry);
//!   * `api` — HTTP client (`reqwest` + `rustls`, no redirects, HTTPS only)
//!     exposing only read-only VK methods (`audio.search`, `audio.getById`);
//!   * `models` — defensive mapping of raw VK JSON to normalized KAY models;
//!   * `provider` — `search`, `resolve_stream`, one stale-URL re-resolve on
//!     HTTP 403/404/410 and one token refresh on VK authorization errors.
//!
//! Secrets never appear in logs or errors; signed audio URLs are redacted in
//! `Debug` output and are only returned inside `ResolvedStream` for the future
//! playback adapter.

mod actions;
mod api;
mod error;
mod models;
mod provider;
pub(crate) mod session;

use std::time::Duration;

use reqwest::Client;

use crate::playback_source::RemoteUriSource;

pub use actions::{
    ParsedAddResponse, ParsedDeleteResponse, parse_add_response, parse_delete_response,
};
pub use api::{HttpVkApi, VkApi};
pub use error::VkError;
pub use models::{
    ResolvedStream, StreamFormat, StreamProbe, VK_PROVIDER_ID, VkAlbum, VkArtist, VkLibraryPage,
    VkPlaylistInfo, VkPlaylistPage, VkSearchPage, VkTrack, VkTrackRef, classify_stream,
    parse_audio_item, parse_audio_page, parse_playlist_item, parse_playlist_page,
    parse_search_page, validate_stream_url, vk_genre_name,
};
pub use provider::{VkLibraryAddResult, VkLibraryDeleteResult, VkProvider};
pub use session::{VkSessionManager, VkSessionProvider, load_session_cookies, session_present};

pub(crate) const VK_USER_AGENT: &str =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:153.0) Gecko/20100101 Firefox/153.0";
pub(crate) const VK_WEB_TOKEN_URL: &str = "https://login.vk.ru/?act=web_token";
pub(crate) const VK_API_BASE: &str = "https://api.vk.ru/method/";
pub(crate) const VK_CLIENT_ID: &str = "6287487";
pub(crate) const VK_API_VERSION: &str = "5.282";

/// Shared async HTTPS-only, no-redirect client builder.
///
/// Uses the async `reqwest::Client` (no blocking client and no private Tokio
/// runtime), so provider futures can run directly on Tauri's existing Tokio
/// runtime. Redirects are disabled so a query-string token can never be
/// forwarded to another host. The client has no cookie store, so VK cookies
/// are never sent to `vkuseraudio.ru` or any other host.
pub(crate) fn build_http_client() -> Result<Client, VkError> {
    Client::builder()
        .timeout(Duration::from_secs(25))
        .connect_timeout(Duration::from_secs(10))
        .user_agent(VK_USER_AGENT)
        .https_only(true)
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| VkError::Transport)
}

/// Converts a provider result into the provider-agnostic `RemoteUriSource`
/// consumed by `PlaybackService`/`GstPipeline`. The stream URI is kept only
/// inside the remote source (redacted in Debug); the stable display path is
/// `"{provider_id}:{track_id}"` (for VK: `vk:owner_id:audio_id`).
pub fn remote_uri_source_from_resolved(resolved: &ResolvedStream) -> RemoteUriSource {
    RemoteUriSource::new(
        resolved.uri.clone(),
        resolved.provider_id.clone(),
        resolved.track_id.clone(),
        format!("{}:{}", resolved.provider_id, resolved.track_id),
    )
}
