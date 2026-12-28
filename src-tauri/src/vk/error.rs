//! Safe, log-friendly error types for the read-only VK provider.
//!
//! None of the variants carry cookies, tokens, full URLs or raw VK
//! diagnostic strings: an error can be logged/displayed to the UI as-is.

use thiserror::Error;

#[derive(Debug, Clone, PartialEq, Eq, Error)]
pub enum VkError {
    #[error("VK session is not connected")]
    NotConnected,
    #[error("VK session expired or was revoked")]
    SessionExpired,
    #[error("VK authorization failed")]
    AuthorizationFailed,
    #[error("VK API rate limit or flood control")]
    RateLimited,
    #[error("VK requires CAPTCHA confirmation")]
    CaptchaRequired,
    #[error("VK API error (code {code})")]
    Api { code: i32 },
    #[error("VK action was rejected")]
    ActionFailed,
    #[error("VK access denied for this action")]
    AccessDenied,
    #[error("VK session storage is unavailable")]
    KeyringUnavailable,
    #[error("VK session storage lookup failed")]
    KeyringLookupFailed,
    #[error("VK session storage write failed")]
    KeyringWriteFailed,
    #[error("VK session storage cleanup failed")]
    KeyringClearFailed,
    #[error("VK web token request failed")]
    WebTokenRequestFailed,
    #[error("VK web token was rejected")]
    WebTokenRejected,
    #[error("VK HTTP transport error")]
    Transport,
    #[error("VK HTTP request failed (status {status})")]
    HttpStatus { status: u16 },
    #[error("VK API returned an unexpected response")]
    UnexpectedResponse,
    #[error("VK search query is empty")]
    EmptyQuery,
    #[error("VK track reference is invalid")]
    InvalidTrackRef,
    #[error("VK track was not found")]
    TrackNotFound,
    #[error("VK stream URL is not allowed")]
    InvalidStreamUrl,
    #[error("VK stream URL expired (HTTP {status})")]
    StreamExpired { status: u16 },
    #[error("VK stream request failed (HTTP {status})")]
    StreamHttpStatus { status: u16 },
    #[error("VK stream could not be fetched")]
    StreamUnavailable,
    #[error("VK stream format is not supported ({format})")]
    UnsupportedStreamFormat { format: String },
    #[error("VK provider internal state is unavailable")]
    Internal,
}

impl From<crate::credential_store::CredentialStoreError> for VkError {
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

impl VkError {
    /// Maps a VK API `error_code` to a safe provider error.
    pub fn from_vk_api_code(code: i32) -> Self {
        match code {
            5 => Self::AuthorizationFailed,
            6 | 9 => Self::RateLimited,
            14 => Self::CaptchaRequired,
            15 | 201 | 203 => Self::AccessDenied,
            other => Self::Api { code: other },
        }
    }

    /// `403`/`404`/`410` mean the signed stream URL should be re-resolved.
    pub fn from_stream_http_status(status: u16) -> Self {
        match status {
            403 | 404 | 410 => Self::StreamExpired { status },
            other => Self::StreamHttpStatus { status: other },
        }
    }

    pub fn is_authorization(&self) -> bool {
        matches!(self, Self::AuthorizationFailed | Self::SessionExpired)
    }

    pub fn is_expired_stream(&self) -> bool {
        matches!(self, Self::StreamExpired { .. })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn maps_vk_codes_and_stream_statuses() {
        assert_eq!(VkError::from_vk_api_code(5), VkError::AuthorizationFailed);
        assert_eq!(VkError::from_vk_api_code(6), VkError::RateLimited);
        assert_eq!(VkError::from_vk_api_code(9), VkError::RateLimited);
        assert_eq!(VkError::from_vk_api_code(14), VkError::CaptchaRequired);
        assert_eq!(VkError::from_vk_api_code(100), VkError::Api { code: 100 });
        for status in [403_u16, 404, 410] {
            assert_eq!(
                VkError::from_stream_http_status(status),
                VkError::StreamExpired { status }
            );
        }
        assert_eq!(
            VkError::from_stream_http_status(500),
            VkError::StreamHttpStatus { status: 500 }
        );
    }
}
