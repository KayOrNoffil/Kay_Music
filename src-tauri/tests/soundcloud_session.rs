//! SC-02A tests: SoundCloud session manager and Secret Service abstraction.
//!
//! All tests use `MemorySoundCloudStore`; no real Secret Service entries,
//! credentials, OAuth requests or user data are touched.

use std::sync::Arc;

use kay_shell_lib::soundcloud::error::SoundCloudError;
use kay_shell_lib::soundcloud::session::{
    KEYRING_ITEM_ACCESS_TOKEN, KEYRING_ITEM_REFRESH_TOKEN, MemorySoundCloudStore,
    MemoryStoreFailure, SoundCloudAppCredentials, SoundCloudSession, SoundCloudSessionManager,
    SoundCloudSessionProvider, SoundCloudSessionStore,
};

fn session_with(
    access: &str,
    refresh: Option<&str>,
    expires_at: Option<u64>,
    now: u64,
) -> SoundCloudSession {
    SoundCloudSession::new(
        access,
        refresh.map(str::to_string),
        expires_at,
        Some("Bearer".to_string()),
        Some("user-123".to_string()),
        now,
    )
}

fn manager() -> (Arc<MemorySoundCloudStore>, SoundCloudSessionManager) {
    let store = Arc::new(MemorySoundCloudStore::new());
    let manager = SoundCloudSessionManager::new(store.clone());
    (store, manager)
}

#[test]
fn saves_reads_and_updates_session_fields() {
    let (_store, manager) = manager();
    let initial = session_with(
        "access-token-one",
        Some("refresh-token-one"),
        Some(2_000),
        1_000,
    );
    manager.save_session(&initial).unwrap();
    assert_eq!(manager.load_session().unwrap(), Some(initial));
    assert!(manager.has_session().unwrap());
    assert!(manager.has_refresh_token().unwrap());

    let updated = session_with(
        "access-token-two",
        Some("refresh-token-two"),
        Some(5_000),
        4_000,
    );
    manager.update_session(&updated).unwrap();
    let loaded = manager.load_session().unwrap().unwrap();
    assert_eq!(loaded.access_token, "access-token-two");
    assert_eq!(loaded.refresh_token.as_deref(), Some("refresh-token-two"));
    assert_eq!(loaded.expires_at, Some(5_000));
    assert_eq!(loaded.token_type.as_deref(), Some("Bearer"));
    assert_eq!(loaded.account_id.as_deref(), Some("user-123"));
    assert_eq!(loaded.connected_at, 4_000);
}

#[test]
fn clears_session_and_keeps_app_credentials_separate() {
    let (_store, manager) = manager();
    manager
        .save_session(&session_with("access", Some("refresh"), Some(2_000), 1_000))
        .unwrap();
    let credentials = SoundCloudAppCredentials::new(
        "client-id",
        "client-secret",
        Some("http://127.0.0.1:8765/callback".to_string()),
    )
    .unwrap();
    manager.save_app_credentials(&credentials).unwrap();
    assert!(manager.app_configured().unwrap());

    manager.clear_session().unwrap();
    assert_eq!(manager.load_session().unwrap(), None);
    assert!(!manager.has_session().unwrap());
    assert!(!manager.has_refresh_token().unwrap());
    assert_eq!(
        manager.access_token_at(1_500),
        Err(SoundCloudError::NotConnected)
    );
    // Local disconnect removes tokens only; app credentials are separate.
    assert!(manager.app_configured().unwrap());

    manager.clear_app_credentials().unwrap();
    assert!(!manager.app_configured().unwrap());
}

#[test]
fn absent_session_has_safe_status_and_errors() {
    let (_store, manager) = manager();
    assert_eq!(manager.load_session().unwrap(), None);
    assert!(!manager.has_session().unwrap());
    assert!(!manager.has_refresh_token().unwrap());
    assert_eq!(
        manager.access_token_at(1_000),
        Err(SoundCloudError::NotConnected)
    );
    let status = manager.session_status_at(1_000).unwrap();
    assert!(!status.present);
    assert!(!status.valid);
    assert!(!status.expired);
    assert!(!status.has_refresh_token);
    assert_eq!(status.expires_at, None);
    assert_eq!(status.connected_at, None);
    assert!(!manager.is_valid_at(1_000).unwrap());
}

#[test]
fn expiry_is_evaluated_without_network_or_refresh() {
    let (_store, manager) = manager();
    manager
        .save_session(&session_with(
            "access-token",
            Some("refresh-token"),
            Some(1_000),
            500,
        ))
        .unwrap();

    let valid = manager.session_status_at(900).unwrap();
    assert!(valid.present);
    assert!(valid.valid);
    assert!(!valid.expired);
    assert!(valid.has_refresh_token);
    assert_eq!(valid.expires_in_sec, Some(100));
    assert_eq!(manager.access_token_at(900).unwrap(), "access-token");

    let expired = manager.session_status_at(1_000).unwrap();
    assert!(expired.present);
    assert!(!expired.valid);
    assert!(expired.expired);
    assert!(expired.has_refresh_token);
    assert_eq!(expired.expires_in_sec, Some(0));
    assert_eq!(
        manager.access_token_at(1_000),
        Err(SoundCloudError::SessionExpired)
    );
    assert_eq!(
        manager.access_token_at(2_000),
        Err(SoundCloudError::SessionExpired)
    );
    assert!(!manager.is_valid_at(1_001).unwrap());
    // Expired session still exists; SC-02C will refresh it.
    assert!(manager.has_session().unwrap());
}

#[test]
fn session_without_expiry_is_valid_while_present() {
    let (_store, manager) = manager();
    manager
        .save_session(&session_with("opaque-token", None, None, 500))
        .unwrap();
    let status = manager.session_status_at(9_999_999).unwrap();
    assert!(status.present);
    assert!(status.valid);
    assert!(!status.expired);
    assert_eq!(status.expires_at, None);
    assert_eq!(status.expires_in_sec, None);
    assert_eq!(manager.access_token_at(9_999_999).unwrap(), "opaque-token");
}

#[test]
fn missing_refresh_token_is_supported_and_not_fabricated() {
    let (_store, manager) = manager();
    manager
        .save_session(&session_with("access-token", None, Some(2_000), 1_000))
        .unwrap();
    let loaded = manager.load_session().unwrap().unwrap();
    assert_eq!(loaded.refresh_token, None);
    assert!(!loaded.has_refresh_token());
    assert!(!manager.has_refresh_token().unwrap());
    let status = manager.session_status_at(1_500).unwrap();
    assert!(status.valid);
    assert!(!status.has_refresh_token);
    assert_eq!(manager.access_token_at(1_500).unwrap(), "access-token");

    // Empty/whitespace refresh values are normalized to absent.
    manager
        .save_session(&session_with("access-token", Some("   "), None, 1_000))
        .unwrap();
    assert_eq!(manager.load_session().unwrap().unwrap().refresh_token, None);
    assert!(!manager.has_refresh_token().unwrap());
}

#[test]
fn empty_access_token_rejected_without_persisting() {
    let (_store, manager) = manager();
    let invalid = session_with("   ", Some("refresh-token"), Some(2_000), 1_000);
    assert_eq!(
        manager.save_session(&invalid),
        Err(SoundCloudError::InvalidSession)
    );
    assert_eq!(manager.load_session().unwrap(), None);
}

#[test]
fn secret_service_unavailable_is_reported_safely() {
    let (store, manager) = manager();
    store.set_failure(Some(MemoryStoreFailure::Unavailable));

    assert_eq!(
        manager.load_session(),
        Err(SoundCloudError::KeyringUnavailable)
    );
    assert_eq!(
        manager.save_session(&session_with("access", Some("refresh"), None, 1)),
        Err(SoundCloudError::KeyringUnavailable)
    );
    assert_eq!(
        manager.clear_session(),
        Err(SoundCloudError::KeyringUnavailable)
    );
    assert_eq!(
        manager.app_credentials(),
        Err(SoundCloudError::KeyringUnavailable)
    );
    assert_eq!(
        manager.save_app_credentials(
            &SoundCloudAppCredentials::new("id", "secret", None).unwrap()
        ),
        Err(SoundCloudError::KeyringUnavailable)
    );
    assert_eq!(
        manager.clear_app_credentials(),
        Err(SoundCloudError::KeyringUnavailable)
    );
    assert_eq!(
        manager.access_token_at(10),
        Err(SoundCloudError::KeyringUnavailable)
    );
    assert_eq!(
        manager.session_status_at(10).err(),
        Some(SoundCloudError::KeyringUnavailable)
    );
    // Trait helper methods must fail closed rather than panic.
    assert!(!manager.is_configured());
    assert!(!manager.is_connected());
}

#[test]
fn store_failure_modes_map_to_specific_safe_errors() {
    let (store, _manager) = manager();
    store.set_failure(Some(MemoryStoreFailure::Lookup));
    assert_eq!(
        store.load_session(),
        Err(SoundCloudError::KeyringLookupFailed)
    );
    assert_eq!(
        store.load_app_credentials(),
        Err(SoundCloudError::KeyringLookupFailed)
    );
    store.set_failure(Some(MemoryStoreFailure::Write));
    assert_eq!(
        store.save_session(&session_with("access", None, None, 1)),
        Err(SoundCloudError::KeyringWriteFailed)
    );
    store.set_failure(Some(MemoryStoreFailure::Clear));
    assert_eq!(store.clear_session(), Err(SoundCloudError::KeyringClearFailed));
    assert_eq!(
        store.clear_app_credentials(),
        Err(SoundCloudError::KeyringClearFailed)
    );

    // Production Secret Service item names are distinct and namespaced.
    assert_eq!(KEYRING_ITEM_ACCESS_TOKEN, "access_token");
    assert_eq!(KEYRING_ITEM_REFRESH_TOKEN, "refresh_token");
}

#[test]
fn app_credentials_roundtrip_and_validation() {
    let (_store, manager) = manager();
    let credentials = SoundCloudAppCredentials::new(
        " local-client-id ",
        " local-client-secret ",
        Some("http://127.0.0.1:8765/callback".to_string()),
    )
    .unwrap();
    assert!(credentials.has_client_secret());
    manager.save_app_credentials(&credentials).unwrap();
    let loaded = manager.app_credentials().unwrap().unwrap();
    assert_eq!(loaded.client_id, "local-client-id");
    assert_eq!(loaded.client_secret, "local-client-secret");
    assert_eq!(
        loaded.redirect_uri.as_deref(),
        Some("http://127.0.0.1:8765/callback")
    );
    assert!(manager.app_configured().unwrap());

    assert_eq!(
        SoundCloudAppCredentials::new("", "secret", None),
        Err(SoundCloudError::InvalidCredentials)
    );
    assert_eq!(
        SoundCloudAppCredentials::new("id", "   ", None),
        Err(SoundCloudError::InvalidCredentials)
    );
    assert_eq!(
        manager.save_app_credentials(&SoundCloudAppCredentials {
            client_id: "id".to_string(),
            client_secret: " ".to_string(),
            redirect_uri: None,
        }),
        Err(SoundCloudError::InvalidCredentials)
    );
}

#[test]
fn debug_and_serialized_diagnostics_never_leak_tokens_or_secrets() {
    let (_store, manager) = manager();
    let session = session_with(
        "TOP-SECRET-ACCESS-TOKEN",
        Some("TOP-SECRET-REFRESH-TOKEN"),
        Some(2_000),
        1_000,
    );
    manager.save_session(&session).unwrap();
    let credentials = SoundCloudAppCredentials::new(
        "TOP-SECRET-CLIENT-ID",
        "TOP-SECRET-CLIENT-SECRET",
        Some("http://127.0.0.1:8765/callback".to_string()),
    )
    .unwrap();
    manager.save_app_credentials(&credentials).unwrap();

    let session_debug = format!("{session:?}");
    let credentials_debug = format!("{credentials:?}");
    let manager_debug = format!("{manager:?}");
    let status = manager.session_status_at(1_500).unwrap();
    let status_json = serde_json::to_string(&status).unwrap();
    let store_debug = format!("{:?}", Arc::new(MemorySoundCloudStore::new()));
    for text in [
        session_debug.as_str(),
        credentials_debug.as_str(),
        manager_debug.as_str(),
        status_json.as_str(),
        store_debug.as_str(),
    ] {
        assert!(!text.contains("TOP-SECRET-ACCESS-TOKEN"), "{text}");
        assert!(!text.contains("TOP-SECRET-REFRESH-TOKEN"), "{text}");
        assert!(!text.contains("TOP-SECRET-CLIENT-ID"), "{text}");
        assert!(!text.contains("TOP-SECRET-CLIENT-SECRET"), "{text}");
    }
    assert!(session_debug.contains("[redacted]"));
    assert!(credentials_debug.contains("[redacted]"));
    for error in [
        SoundCloudError::KeyringUnavailable,
        SoundCloudError::InvalidSession,
        SoundCloudError::SessionExpired,
    ] {
        let debug = format!("{error:?}");
        let display = error.to_string();
        assert!(!debug.contains("TOP-SECRET"));
        assert!(!display.contains("TOP-SECRET"));
    }
}

#[tokio::test]
async fn manager_implements_session_provider_contract() {
    let (_store, manager) = manager();
    assert!(!manager.is_configured());
    assert!(!manager.is_connected());
    assert_eq!(
        manager.access_token().await,
        Err(SoundCloudError::NotConnected)
    );

    manager
        .save_app_credentials(
            &SoundCloudAppCredentials::new("id", "secret", None).unwrap(),
        )
        .unwrap();
    assert!(manager.is_configured());

    manager
        .save_session(&session_with(
            "provider-access-token",
            Some("provider-refresh-token"),
            Some(u64::MAX),
            1_000,
        ))
        .unwrap();
    assert!(manager.is_connected());
    assert_eq!(manager.access_token().await.unwrap(), "provider-access-token");

    manager.clear_session().unwrap();
    assert!(!manager.is_connected());
    assert_eq!(
        manager.access_token().await,
        Err(SoundCloudError::NotConnected)
    );
}
