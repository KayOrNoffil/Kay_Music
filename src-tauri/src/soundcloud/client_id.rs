//! Client-id abstraction for the unofficial web API.
//!
//! SoundCloud API Terms prohibit using another app's client id and scraping.
//! Therefore this module implements NO automatic discovery/extraction from the
//! web player. A client id must be supplied explicitly by an approved source
//! (or a test double); the default source is unavailable and keeps the
//! unofficial backend disabled.

use crate::soundcloud::error::SoundCloudError;

pub trait ClientIdSource: Send + Sync {
    fn client_id(&self) -> Result<String, SoundCloudError>;
}

/// Default source: no client id is available and no discovery is attempted.
#[derive(Debug, Default, Clone, Copy)]
pub struct UnavailableClientId;

impl ClientIdSource for UnavailableClientId {
    fn client_id(&self) -> Result<String, SoundCloudError> {
        Err(SoundCloudError::ClientIdUnavailable)
    }
}

/// Explicitly supplied client id (tests or a future confirmed admissible
/// source). Values are never logged; `Debug` is redacted.
pub struct StaticClientId {
    value: String,
}

impl std::fmt::Debug for StaticClientId {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("StaticClientId { value: \"[redacted]\" }")
    }
}

impl StaticClientId {
    pub fn new(value: impl Into<String>) -> Result<Self, SoundCloudError> {
        let value = value.into();
        validate_client_id(&value)?;
        Ok(Self { value })
    }
}

impl ClientIdSource for StaticClientId {
    fn client_id(&self) -> Result<String, SoundCloudError> {
        Ok(self.value.clone())
    }
}

/// SoundCloud web client ids observed in the wild are 32 alphanumeric chars.
/// Validation prevents query injection and accidental garbage.
pub fn validate_client_id(value: &str) -> Result<(), SoundCloudError> {
    let trimmed = value.trim();
    if trimmed.len() != 32 || !trimmed.chars().all(|ch| ch.is_ascii_alphanumeric()) {
        return Err(SoundCloudError::ClientIdUnavailable);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unavailable_source_never_discovers() {
        assert_eq!(
            UnavailableClientId.client_id(),
            Err(SoundCloudError::ClientIdUnavailable)
        );
    }

    #[test]
    fn static_source_validates_and_redacts() {
        let source = StaticClientId::new("A".repeat(32)).expect("valid id");
        assert_eq!(source.client_id().expect("configured").len(), 32);
        assert!(format!("{source:?}").contains("[redacted]"));
        assert!(!format!("{source:?}").contains('A'));
        assert!(StaticClientId::new("short").is_err());
        assert!(StaticClientId::new("A".repeat(31) + "!").is_err());
        assert!(validate_client_id(&"B".repeat(32)).is_ok());
    }
}
