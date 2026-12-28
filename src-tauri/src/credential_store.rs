//! Shared operating-system credential storage.
//!
//! Windows uses the Current User Windows Credential Manager through the
//! `keyring` crate's native Windows backend. Linux keeps the existing Secret
//! Service integration through `secret-tool`. Callers choose a `service`,
//! `provider` and `item`; these identifiers are preserved verbatim and form the
//! Windows credential's target name. Secret values are never logged and are
//! never included in error values.

use std::fmt;

#[cfg(target_os = "linux")]
use std::io::Write;
#[cfg(target_os = "linux")]
use std::process::{Command, Stdio};

/// Safe credential-store error categories. Messages deliberately contain no
/// secret values, credential blobs, commands or platform error text.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CredentialStoreError {
    Unavailable,
    LookupFailed,
    WriteFailed,
    ClearFailed,
}

impl fmt::Display for CredentialStoreError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::Unavailable => "credential store is unavailable",
            Self::LookupFailed => "credential store lookup failed",
            Self::WriteFailed => "credential store write failed",
            Self::ClearFailed => "credential store cleanup failed",
        })
    }
}

impl std::error::Error for CredentialStoreError {}

/// One namespace in the OS credential store.
///
/// On Windows each entry is a generic credential whose target name is
/// `service/provider/item`; the label is used as the credential user name. On
/// Linux the same three values are passed as `secret-tool` attributes.
#[derive(Clone)]
pub struct CredentialStore {
    service: String,
    provider: String,
    label: String,
}

impl fmt::Debug for CredentialStore {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("CredentialStore")
            .field("service", &self.service)
            .field("provider", &self.provider)
            .field("label", &self.label)
            .finish()
    }
}

impl CredentialStore {
    pub fn new(
        service: impl Into<String>,
        provider: impl Into<String>,
        label: impl Into<String>,
    ) -> Self {
        Self {
            service: service.into(),
            provider: provider.into(),
            label: label.into(),
        }
    }

    pub fn target_name(&self, item: &str) -> String {
        format!("{}/{}/{}", self.service, self.provider, item)
    }

    fn validate(&self, item: &str) -> Result<(), CredentialStoreError> {
        if self.service.trim().is_empty()
            || self.provider.trim().is_empty()
            || item.trim().is_empty()
        {
            return Err(CredentialStoreError::Unavailable);
        }
        Ok(())
    }

    /// Returns `None` when the item does not exist.
    pub fn lookup(&self, item: &str) -> Result<Option<String>, CredentialStoreError> {
        self.validate(item)?;
        self.lookup_platform(item)
    }

    /// Stores or replaces the item. The value is passed only to the OS backend.
    pub fn store(&self, item: &str, value: &str) -> Result<(), CredentialStoreError> {
        self.validate(item)?;
        self.store_platform(item, value)
    }

    /// Removes the item. Removing a missing item is treated as success.
    pub fn clear(&self, item: &str) -> Result<(), CredentialStoreError> {
        self.validate(item)?;
        self.clear_platform(item)
    }

    #[cfg(target_os = "windows")]
    fn lookup_platform(&self, item: &str) -> Result<Option<String>, CredentialStoreError> {
        let entry =
            keyring::Entry::new_with_target(&self.target_name(item), &self.service, &self.label)
                .map_err(|_| CredentialStoreError::Unavailable)?;
        match entry.get_password() {
            Ok(value) => {
                let value = value.trim();
                Ok((!value.is_empty()).then(|| value.to_string()))
            }
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(_) => Err(CredentialStoreError::LookupFailed),
        }
    }

    #[cfg(target_os = "windows")]
    fn store_platform(&self, item: &str, value: &str) -> Result<(), CredentialStoreError> {
        let entry =
            keyring::Entry::new_with_target(&self.target_name(item), &self.service, &self.label)
                .map_err(|_| CredentialStoreError::Unavailable)?;
        entry
            .set_password(value)
            .map_err(|_| CredentialStoreError::WriteFailed)
    }

    #[cfg(target_os = "windows")]
    fn clear_platform(&self, item: &str) -> Result<(), CredentialStoreError> {
        let entry =
            keyring::Entry::new_with_target(&self.target_name(item), &self.service, &self.label)
                .map_err(|_| CredentialStoreError::Unavailable)?;
        match entry.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(_) => Err(CredentialStoreError::ClearFailed),
        }
    }

    #[cfg(target_os = "linux")]
    fn secret_tool_attrs(&self, item: &str) -> Vec<String> {
        vec![
            "service".to_string(),
            self.service.clone(),
            "provider".to_string(),
            self.provider.clone(),
            "item".to_string(),
            item.to_string(),
        ]
    }

    #[cfg(target_os = "linux")]
    fn lookup_platform(&self, item: &str) -> Result<Option<String>, CredentialStoreError> {
        let output = Command::new("secret-tool")
            .arg("lookup")
            .args(self.secret_tool_attrs(item))
            .output()
            .map_err(|_| CredentialStoreError::Unavailable)?;
        if output.status.success() {
            let value = String::from_utf8_lossy(&output.stdout).trim().to_string();
            Ok((!value.is_empty()).then_some(value))
        } else if output.status.code() == Some(1) {
            Ok(None)
        } else {
            Err(CredentialStoreError::LookupFailed)
        }
    }

    #[cfg(target_os = "linux")]
    fn store_platform(&self, item: &str, value: &str) -> Result<(), CredentialStoreError> {
        let mut child = Command::new("secret-tool")
            .arg("store")
            .arg(format!("--label={}", self.label))
            .args(self.secret_tool_attrs(item))
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|_| CredentialStoreError::Unavailable)?;
        if let Some(mut stdin) = child.stdin.take() {
            stdin
                .write_all(value.as_bytes())
                .map_err(|_| CredentialStoreError::WriteFailed)?;
        }
        let status = child
            .wait()
            .map_err(|_| CredentialStoreError::WriteFailed)?;
        if status.success() {
            Ok(())
        } else {
            Err(CredentialStoreError::WriteFailed)
        }
    }

    #[cfg(target_os = "linux")]
    fn clear_platform(&self, item: &str) -> Result<(), CredentialStoreError> {
        let status = Command::new("secret-tool")
            .arg("clear")
            .args(self.secret_tool_attrs(item))
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map_err(|_| CredentialStoreError::Unavailable)?;
        if status.success() || status.code() == Some(1) {
            Ok(())
        } else {
            Err(CredentialStoreError::ClearFailed)
        }
    }

    #[cfg(not(any(target_os = "windows", target_os = "linux")))]
    fn lookup_platform(&self, _item: &str) -> Result<Option<String>, CredentialStoreError> {
        Err(CredentialStoreError::Unavailable)
    }

    #[cfg(not(any(target_os = "windows", target_os = "linux")))]
    fn store_platform(&self, _item: &str, _value: &str) -> Result<(), CredentialStoreError> {
        Err(CredentialStoreError::Unavailable)
    }

    #[cfg(not(any(target_os = "windows", target_os = "linux")))]
    fn clear_platform(&self, _item: &str) -> Result<(), CredentialStoreError> {
        Err(CredentialStoreError::Unavailable)
    }
}

#[cfg(all(test, target_os = "windows"))]
pub(crate) static CREDENTIAL_STORE_TEST_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn target_name_preserves_service_provider_and_item() {
        let store = CredentialStore::new("kay-music", "vk", "VK test label");
        assert_eq!(store.target_name("p"), "kay-music/vk/p");
    }

    #[cfg(target_os = "windows")]
    struct IsolatedWindowsCredential {
        store: CredentialStore,
        item: &'static str,
        _lock: std::sync::MutexGuard<'static, ()>,
    }

    #[cfg(target_os = "windows")]
    impl IsolatedWindowsCredential {
        fn new() -> Self {
            use std::sync::atomic::{AtomicU64, Ordering};
            use std::time::{SystemTime, UNIX_EPOCH};

            static COUNTER: AtomicU64 = AtomicU64::new(0);
            let sequence = COUNTER.fetch_add(1, Ordering::SeqCst);
            let nanos = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|duration| duration.as_nanos())
                .unwrap_or(0);
            let service = format!(
                "kay-music-credential-store-test-{}-{sequence}-{nanos}",
                std::process::id()
            );
            let lock = CREDENTIAL_STORE_TEST_LOCK
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            Self {
                store: CredentialStore::new(service, "windows-test", "KAY Music test credential"),
                item: "roundtrip",
                _lock: lock,
            }
        }
    }

    #[cfg(target_os = "windows")]
    impl Drop for IsolatedWindowsCredential {
        fn drop(&mut self) {
            let _ = self.store.clear(self.item);
        }
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn windows_credential_manager_roundtrip_and_delete() {
        let test = IsolatedWindowsCredential::new();
        test.store.clear(test.item).unwrap();
        assert_eq!(test.store.lookup(test.item).unwrap(), None);

        test.store.store(test.item, "w02-isolated-secret").unwrap();
        assert_eq!(
            test.store.lookup(test.item).unwrap(),
            Some("w02-isolated-secret".to_string())
        );
        test.store.clear(test.item).unwrap();
        assert_eq!(test.store.lookup(test.item).unwrap(), None);
    }
}
