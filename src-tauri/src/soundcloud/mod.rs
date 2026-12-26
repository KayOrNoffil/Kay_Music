//! SoundCloud provider skeleton (SC-01) — isolated from Player Core, queue,
//! VK and local libraries.
//!
//! Admissibility: only the official API backend is wired into the production
//! provider (and only after SC-02 supplies a session). The unofficial web v2
//! adapter exists behind an explicit client-id source and is never enabled
//! automatically.

pub mod api;
pub mod api_official;
pub mod api_v2;
pub mod client_id;
pub mod commands;
pub mod error;
pub mod http;
pub mod models;
pub mod oauth;
pub mod provider;
pub mod session;
pub mod web_api;
pub mod web_session;

pub use api::{SearchRequest, SoundCloudApi, normalize_search_request};
pub use client_id::{ClientIdSource, StaticClientId, UnavailableClientId};
pub use error::SoundCloudError;
pub use http::{
    HttpResponse, RateLimitConfig, RateLimiter, ReqwestTransport, SoundCloudClient,
    SoundCloudEndpoints, SoundCloudTransport, build_http_client, parse_retry_after,
    validate_api_url, validate_artwork_url,
};
pub use models::{
    SoundCloudBackendKind, SoundCloudCapabilities, SoundCloudPlaylist, SoundCloudPlaylistTrack,
    SoundCloudSearchItem, SoundCloudSearchKind, SoundCloudSearchPage, SoundCloudTrack,
    SoundCloudTrackRef, SoundCloudTrackStats, SoundCloudUnavailableReason, SoundCloudUser,
    parse_playlist, parse_search_page, parse_track, parse_user,
};
pub use oauth::{
    LoopbackCallbackServer, OAuthCallbackParams, OAuthCallbackOutcome, OAuthFlow, OAuthGrant,
    OAuthPkce, OAuthTokens, SoundCloudAccountInfo, SoundCloudOAuthClient,
};
pub use provider::{SoundCloudProvider, SoundCloudProviderStatus};
pub use web_api::{
    ResolvedSoundCloudStream, SoundCloudLibraryPage, SoundCloudLibrarySection, WebApiRuntime,
};
pub use web_session::{KEYRING_ITEM_WEBVIEW_TOKEN, WebSession};
pub use session::{
    KEYRING_ITEM_ACCESS_TOKEN, KEYRING_ITEM_APP_META, KEYRING_ITEM_CLIENT_SECRET,
    KEYRING_ITEM_REFRESH_TOKEN, KEYRING_ITEM_SESSION_META, MemorySoundCloudStore,
    MemoryStoreFailure, NoSession, SOUNDCLOUD_KEYRING_PROVIDER, SOUNDCLOUD_KEYRING_SERVICE,
    SecretServiceSoundCloudStore, SoundCloudAppCredentials, SoundCloudSecretStore,
    SoundCloudSession, SoundCloudSessionManager, SoundCloudSessionProvider, SoundCloudSessionStatus,
    SoundCloudSessionStore,
};

pub const SOUNDCLOUD_PROVIDER_ID: &str = "soundcloud";
pub const SOUNDCLOUD_AUTH_BASE: &str = "https://secure.soundcloud.com";
