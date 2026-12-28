//! Provider-agnostic playback source used by Player Core.
//!
//! `LocalFile` keeps the existing local-file behavior. `RemoteUri` carries a
//! short-lived, already validated stream URI plus stable provider/track
//! identity. The URI is redacted in `Debug` and must never be used as a track
//! identity or logged.

use std::fmt;
use std::path::{Path, PathBuf};

#[derive(Clone, PartialEq, Eq)]
pub struct RemoteUriSource {
    /// Ephemeral signed stream URL (validated by the provider before load).
    pub uri: String,
    pub provider_id: String,
    /// Stable provider track id (`owner_id:audio_id` for VK).
    pub track_id: String,
    /// Stable, non-secret path used in PlaybackStatus/AudioFrame and frontend
    /// correlation (`vk:owner_id:audio_id`).
    pub display_path: String,
}

impl RemoteUriSource {
    pub fn new(
        uri: impl Into<String>,
        provider_id: impl Into<String>,
        track_id: impl Into<String>,
        display_path: impl Into<String>,
    ) -> Self {
        Self {
            uri: uri.into(),
            provider_id: provider_id.into(),
            track_id: track_id.into(),
            display_path: display_path.into(),
        }
    }

    pub fn redacted_debug(&self) -> String {
        format!(
            "RemoteUriSource {{ uri: \"[redacted]\", provider_id: {:?}, track_id: {:?}, display_path: {:?} }}",
            self.provider_id, self.track_id, self.display_path
        )
    }
}

impl fmt::Debug for RemoteUriSource {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.redacted_debug())
    }
}

#[derive(Clone, PartialEq, Eq)]
pub enum PlaybackSource {
    LocalFile(PathBuf),
    RemoteUri(RemoteUriSource),
}

impl fmt::Debug for PlaybackSource {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::LocalFile(path) => f.debug_tuple("LocalFile").field(path).finish(),
            Self::RemoteUri(remote) => f.debug_tuple("RemoteUri").field(remote).finish(),
        }
    }
}

impl PlaybackSource {
    pub fn local(path: impl Into<PathBuf>) -> Self {
        Self::LocalFile(path.into())
    }

    pub fn remote(remote: RemoteUriSource) -> Self {
        Self::RemoteUri(remote)
    }

    /// Stable identity used in PlaybackStatus/AudioFrame and frontend state.
    /// Local files keep their original path string; remote tracks use the
    /// provider's stable display path, never the ephemeral URL.
    pub fn display_path(&self) -> String {
        match self {
            Self::LocalFile(path) => path.to_string_lossy().into_owned(),
            Self::RemoteUri(remote) => remote.display_path.clone(),
        }
    }

    pub fn local_path(&self) -> Option<&Path> {
        match self {
            Self::LocalFile(path) => Some(path.as_path()),
            Self::RemoteUri(_) => None,
        }
    }

    pub fn remote_source(&self) -> Option<&RemoteUriSource> {
        match self {
            Self::LocalFile(_) => None,
            Self::RemoteUri(remote) => Some(remote),
        }
    }

    /// Converts the source into the URI passed to `uridecodebin`.
    pub fn gstreamer_uri(&self) -> Result<String, String> {
        match self {
            Self::LocalFile(path) => {
                let absolute = if path.is_absolute() {
                    path.clone()
                } else {
                    std::fs::canonicalize(path)
                        .map_err(|e| format!("failed to canonicalize path: {e}"))?
                };
                url::Url::from_file_path(&absolute)
                    .map(|uri| uri.to_string())
                    .map_err(|_| "failed to build file URI".to_string())
            }
            Self::RemoteUri(remote) => {
                if remote.uri.starts_with("https://")
                    && !remote.uri.chars().any(char::is_whitespace)
                {
                    Ok(remote.uri.clone())
                } else {
                    Err("remote playback URI must use https".to_string())
                }
            }
        }
    }
}

/// Replaces http(s) URLs in diagnostic text with `<url>` so a signed stream
/// URL cannot leak into PlaybackStatus, logs or UI toasts.
pub fn redact_urls(input: &str) -> String {
    let mut output = String::with_capacity(input.len());
    let mut rest = input;
    loop {
        let http = rest.find("http://");
        let https = rest.find("https://");
        let next = match (http, https) {
            (Some(a), Some(b)) => Some(a.min(b)),
            (Some(a), None) => Some(a),
            (None, Some(b)) => Some(b),
            (None, None) => None,
        };
        let Some(index) = next else {
            output.push_str(rest);
            break;
        };
        output.push_str(&rest[..index]);
        output.push_str("<url>");
        let after = &rest[index..];
        let end = after
            .char_indices()
            .find(|(pos, ch)| *pos > 0 && (ch.is_whitespace() || *ch == '"' || *ch == '\''))
            .map(|(pos, _)| pos)
            .unwrap_or(after.len());
        rest = &after[end..];
    }
    output
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn local_source_display_path_matches_input() {
        let path = std::env::temp_dir().join("song.mp3");
        let source = PlaybackSource::local(&path);
        assert_eq!(source.display_path(), path.to_string_lossy());
        let uri = source.gstreamer_uri().unwrap();
        assert_eq!(uri, url::Url::from_file_path(&path).unwrap().to_string());
        assert!(uri.starts_with("file:///"));
        assert!(source.local_path().is_some());
        assert!(source.remote_source().is_none());
    }

    #[test]
    fn remote_source_debug_and_uri_validation() {
        let remote = RemoteUriSource::new(
            "https://psv4.vkuseraudio.ru/a/b/file.mp3?siren=1",
            "vk",
            "1:2",
            "vk:1:2",
        );
        let source = PlaybackSource::remote(remote);
        assert_eq!(source.display_path(), "vk:1:2");
        assert_eq!(source.remote_source().unwrap().provider_id, "vk");
        assert_eq!(source.remote_source().unwrap().track_id, "1:2");
        assert_eq!(
            source.gstreamer_uri().unwrap(),
            "https://psv4.vkuseraudio.ru/a/b/file.mp3?siren=1"
        );
        let debug = format!("{:?}", source);
        assert!(debug.contains("[redacted]"));
        assert!(!debug.contains("psv4"));
        let bad = PlaybackSource::remote(RemoteUriSource::new(
            "http://psv4.vkuseraudio.ru/a.mp3",
            "vk",
            "1:2",
            "vk:1:2",
        ));
        assert!(bad.gstreamer_uri().is_err());
    }

    #[test]
    fn redacts_urls_in_error_text() {
        let text = "Could not open (403), URL: https://psv4.vkuseraudio.ru/a/b/file.mp3?siren=1 Redirect to: (NULL)";
        let redacted = redact_urls(text);
        assert!(redacted.contains("<url>"));
        assert!(!redacted.contains("https://"));
        assert!(!redacted.contains("file.mp3"));
        assert!(redacted.contains("(403)"));
    }
}
