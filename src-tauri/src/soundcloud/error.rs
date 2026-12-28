//! Safe, log-friendly error types for the SoundCloud provider skeleton.
//!
//! No variant carries tokens, client ids, API URLs, signed stream URLs or raw
//! response bodies: errors can be logged or shown to the user as-is.

use thiserror::Error;

#[derive(Debug, Clone, PartialEq, Eq, Error)]
pub enum SoundCloudError {
    #[error("SoundCloud is not configured")]
    NotConfigured,
    #[error("SoundCloud account is not connected")]
    NotConnected,
    #[error("SoundCloud session expired or was revoked")]
    SessionExpired,
    #[error("SoundCloud authorization failed")]
    AuthorizationFailed,
    #[error("SoundCloud access is denied")]
    AccessDenied,
    #[error("SoundCloud client id is unavailable")]
    ClientIdUnavailable,
    #[error("SoundCloud backend is not enabled by the admissibility policy")]
    AdmissibilityUnconfirmed,
    #[error("SoundCloud API rate limit reached")]
    RateLimited { retry_after_sec: Option<u64> },
    #[error("SoundCloud request failed")]
    Transport,
    #[error("SoundCloud HTTP request failed (status {status})")]
    HttpStatus { status: u16 },
    #[error("SoundCloud API returned an unexpected response")]
    UnexpectedResponse,
    #[error("SoundCloud search query is empty")]
    EmptyQuery,
    #[error("SoundCloud track reference is invalid")]
    InvalidTrackRef,
    #[error("SoundCloud URL is not allowed")]
    InvalidUrl,
    #[error("SoundCloud operation is not supported by this backend")]
    Unsupported,
    #[error("SoundCloud object was not found")]
    NotFound,
    #[error("SoundCloud content is unavailable: {reason}")]
    Unavailable { reason: String },
    #[error("SoundCloud content is DRM protected")]
    DrmProtected,
    #[error("SoundCloud track is available only as a preview")]
    PreviewOnly,
    #[error("SoundCloud session storage is unavailable")]
    KeyringUnavailable,
    #[error("SoundCloud session storage lookup failed")]
    KeyringLookupFailed,
    #[error("SoundCloud session storage write failed")]
    KeyringWriteFailed,
    #[error("SoundCloud session storage cleanup failed")]
    KeyringClearFailed,
    #[error("SoundCloud session data is invalid")]
    InvalidSession,
    #[error("SoundCloud application credentials are invalid")]
    InvalidCredentials,
    #[error("SoundCloud OAuth random source is unavailable")]
    OAuthRandomUnavailable,
    #[error("SoundCloud OAuth state does not match")]
    OAuthStateMismatch,
    #[error("SoundCloud authorization was cancelled")]
    OAuthCancelled,
    #[error("SoundCloud authorization timed out")]
    OAuthTimeout,
    #[error("SoundCloud authorization callback reported an error")]
    OAuthCallbackError,
    #[error("SoundCloud authorization callback is invalid")]
    OAuthCallbackInvalid,
    #[error("SoundCloud callback server could not bind the local port")]
    OAuthCallbackBindFailed,
    #[error("SoundCloud callback server failed")]
    OAuthCallbackServerFailed,
    #[error("SoundCloud authorization code was already used")]
    OAuthCodeAlreadyUsed,
    #[error("SoundCloud OAuth client credentials were rejected")]
    InvalidClient,
    #[error("SoundCloud OAuth grant was rejected")]
    InvalidGrant,
    #[error("SoundCloud OAuth scope was rejected")]
    InvalidScope,
    #[error("SoundCloud token exchange failed")]
    TokenExchangeFailed,
    #[error("SoundCloud refresh token is missing")]
    MissingRefreshToken,
}

impl From<crate::credential_store::CredentialStoreError> for SoundCloudError {
    fn from(error: crate::credential_store::CredentialStoreError) -> Self {
        match error {
            crate::credential_store::CredentialStoreError::Unavailable => Self::KeyringUnavailable,
            crate::credential_store::CredentialStoreError::LookupFailed => {
                Self::KeyringLookupFailed
            }
            crate::credential_store::CredentialStoreError::WriteFailed => Self::KeyringWriteFailed,
            crate::credential_store::CredentialStoreError::ClearFailed => Self::KeyringClearFailed,
        }
    }
}

impl SoundCloudError {
    /// Maps a non-success HTTP status to a safe provider error. The response
    /// body and request URL are intentionally never included.
    pub fn from_http_status(status: u16, retry_after_sec: Option<u64>) -> Self {
        match status {
            401 => Self::AuthorizationFailed,
            403 => Self::AccessDenied,
            404 => Self::NotFound,
            429 => Self::RateLimited { retry_after_sec },
            100..=599 => Self::HttpStatus { status },
            _ => Self::UnexpectedResponse,
        }
    }

    pub fn is_authorization(&self) -> bool {
        matches!(
            self,
            Self::AuthorizationFailed
                | Self::SessionExpired
                | Self::NotConnected
                | Self::InvalidGrant
                | Self::MissingRefreshToken
        )
    }

    pub fn is_rate_limited(&self) -> bool {
        matches!(self, Self::RateLimited { .. })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn maps_http_statuses_without_leaking_details() {
        assert_eq!(
            SoundCloudError::from_http_status(401, None),
            SoundCloudError::AuthorizationFailed
        );
        assert_eq!(
            SoundCloudError::from_http_status(403, None),
            SoundCloudError::AccessDenied
        );
        assert_eq!(
            SoundCloudError::from_http_status(404, None),
            SoundCloudError::NotFound
        );
        assert_eq!(
            SoundCloudError::from_http_status(429, Some(30)),
            SoundCloudError::RateLimited {
                retry_after_sec: Some(30)
            }
        );
        assert_eq!(
            SoundCloudError::from_http_status(503, None),
            SoundCloudError::HttpStatus { status: 503 }
        );
        let error = SoundCloudError::RateLimited {
            retry_after_sec: Some(12),
        };
        assert!(error.is_rate_limited());
        assert!(!format!("{error:?}").contains("http"));
        assert!(!error.to_string().contains("token"));
    }

    #[test]
    fn authorization_predicate_covers_expected_variants() {
        assert!(SoundCloudError::AuthorizationFailed.is_authorization());
        assert!(SoundCloudError::SessionExpired.is_authorization());
        assert!(SoundCloudError::NotConnected.is_authorization());
        assert!(!SoundCloudError::NotConfigured.is_authorization());
    }
}
