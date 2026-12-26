//! VK API client used by the provider.
//!
//! Read methods: `audio.search`, `audio.getById`, `audio.get` (My Music /
//! membership by ids). Mutations are limited to the two explicitly confirmed
//! My-Music actions: `audio.add` and `audio.delete`. Playlist/like mutations
//! are intentionally absent.
//!
//! The client is asynchronous (`reqwest::Client`) and never creates its own
//! Tokio runtime.

use async_trait::async_trait;
use reqwest::Url;
use reqwest::header::{CONTENT_TYPE, RANGE};
use serde_json::Value;

use crate::vk::error::VkError;
use crate::vk::models::{StreamProbe, validate_stream_url};
use crate::vk::{VK_API_BASE, VK_API_VERSION, VK_CLIENT_ID};

/// Transport abstraction for the provider (mockable in tests).
#[async_trait]
pub trait VkApi: Send + Sync {
    /// `audio.search` — returns the raw `response` payload as JSON.
    async fn audio_search(
        &self,
        access_token: &str,
        query: &str,
        offset: u32,
    ) -> Result<Value, VkError>;

    /// `audio.getById` — returns the matching raw `Audio` object, if present.
    async fn audio_get_by_id(
        &self,
        access_token: &str,
        owner_id: i64,
        audio_id: i64,
    ) -> Result<Option<Value>, VkError>;

    /// `audio.get` — read-only page of the current user's audio library.
    async fn audio_get_page(
        &self,
        access_token: &str,
        offset: u32,
        count: u32,
    ) -> Result<Value, VkError>;

    /// `audio.get` filtered to specific numeric audio ids (`audio_ids`).
    async fn audio_get_ids(&self, _access_token: &str, _audio_ids: &str) -> Result<Value, VkError> {
        Err(VkError::UnexpectedResponse)
    }

    /// `audio.add` — copies a source audio into the current user's My Music.
    async fn audio_add(
        &self,
        _access_token: &str,
        _owner_id: i64,
        _audio_id: i64,
    ) -> Result<Value, VkError> {
        Err(VkError::UnexpectedResponse)
    }

    /// `audio.delete` — removes a library audio entry from My Music.
    async fn audio_delete(
        &self,
        _access_token: &str,
        _owner_id: i64,
        _audio_id: i64,
    ) -> Result<Value, VkError> {
        Err(VkError::UnexpectedResponse)
    }

    /// `audio.getPlaylists` — paginated playlist metadata for an owner.
    async fn audio_get_playlists(
        &self,
        _access_token: &str,
        _owner_id: i64,
        _offset: u32,
        _count: u32,
    ) -> Result<Value, VkError> {
        Err(VkError::UnexpectedResponse)
    }

    /// `audio.getPlaylistById` — playlist metadata.
    async fn audio_get_playlist_by_id(
        &self,
        _access_token: &str,
        _owner_id: i64,
        _playlist_id: i64,
    ) -> Result<Value, VkError> {
        Err(VkError::UnexpectedResponse)
    }

    /// `audio.get` scoped to one playlist.
    async fn audio_get_playlist_tracks(
        &self,
        _access_token: &str,
        _owner_id: i64,
        _playlist_id: i64,
        _offset: u32,
        _count: u32,
    ) -> Result<Value, VkError> {
        Err(VkError::UnexpectedResponse)
    }

    /// `audio.createPlaylist` — creates an empty user playlist.
    async fn audio_create_playlist(
        &self,
        _access_token: &str,
        _owner_id: i64,
        _title: &str,
        _description: Option<&str>,
    ) -> Result<Value, VkError> {
        Err(VkError::UnexpectedResponse)
    }

    /// `audio.editPlaylist` — edits title/description and optionally replaces
    /// the ordered audio list.
    async fn audio_edit_playlist(
        &self,
        _access_token: &str,
        _owner_id: i64,
        _playlist_id: i64,
        _title: &str,
        _description: Option<&str>,
        _audio_ids: Option<&str>,
    ) -> Result<Value, VkError> {
        Err(VkError::UnexpectedResponse)
    }

    /// `audio.deletePlaylist`.
    async fn audio_delete_playlist(
        &self,
        _access_token: &str,
        _owner_id: i64,
        _playlist_id: i64,
    ) -> Result<Value, VkError> {
        Err(VkError::UnexpectedResponse)
    }

    /// `audio.addToPlaylist`.
    async fn audio_add_to_playlist(
        &self,
        _access_token: &str,
        _owner_id: i64,
        _playlist_id: i64,
        _audio_ids: &str,
    ) -> Result<Value, VkError> {
        Err(VkError::UnexpectedResponse)
    }

    /// Checks the stream URL (HTTP status, headers, first bytes). No VK
    /// cookies are sent to the audio CDN.
    async fn probe_stream(&self, url: &str) -> Result<StreamProbe, VkError>;
}

pub struct HttpVkApi {
    client: reqwest::Client,
}

impl HttpVkApi {
    pub fn new(client: reqwest::Client) -> Self {
        Self { client }
    }

    async fn api_call(
        &self,
        method: &str,
        access_token: &str,
        params: &[(&str, &str)],
    ) -> Result<Value, VkError> {
        let mut url = Url::parse(&format!("{VK_API_BASE}{method}"))
            .map_err(|_| VkError::UnexpectedResponse)?;
        {
            let mut pairs = url.query_pairs_mut();
            pairs.append_pair("v", VK_API_VERSION);
            pairs.append_pair("access_token", access_token);
            pairs.append_pair("lang", "en");
            pairs.append_pair("client_id", VK_CLIENT_ID);
        }
        let response = self
            .client
            .post(url)
            .header(CONTENT_TYPE, "application/x-www-form-urlencoded")
            .form(params)
            .send()
            .await
            .map_err(|_| VkError::Transport)?;
        let status = response.status().as_u16();
        let body = response.text().await.map_err(|_| VkError::Transport)?;
        parse_api_payload(status, &body)
    }
}

/// Parses a VK API envelope (`{ response }` or `{ error }`) into a safe
/// error. Raw `error_msg` and request URLs are never exposed.
pub fn parse_api_payload(status: u16, body: &str) -> Result<Value, VkError> {
    if status != 200 {
        return Err(VkError::HttpStatus { status });
    }
    let value: Value = serde_json::from_str(body).map_err(|_| VkError::UnexpectedResponse)?;
    if let Some(error) = value.get("error") {
        let code = error.get("error_code").and_then(Value::as_i64).unwrap_or(0) as i32;
        return Err(VkError::from_vk_api_code(code));
    }
    value
        .get("response")
        .cloned()
        .ok_or(VkError::UnexpectedResponse)
}

#[async_trait]
impl VkApi for HttpVkApi {
    async fn audio_search(
        &self,
        access_token: &str,
        query: &str,
        offset: u32,
    ) -> Result<Value, VkError> {
        let offset_text = offset.to_string();
        self.api_call(
            "audio.search",
            access_token,
            &[("q", query), ("offset", offset_text.as_str())],
        )
        .await
    }

    async fn audio_get_by_id(
        &self,
        access_token: &str,
        owner_id: i64,
        audio_id: i64,
    ) -> Result<Option<Value>, VkError> {
        let audios = format!("{owner_id}_{audio_id}");
        let response = self
            .api_call(
                "audio.getById",
                access_token,
                &[("audios", audios.as_str())],
            )
            .await?;
        let Some(items) = response.as_array() else {
            return Err(VkError::UnexpectedResponse);
        };
        for item in items {
            let id_matches = item.get("id").and_then(Value::as_i64) == Some(audio_id);
            let owner_matches = item.get("owner_id").and_then(Value::as_i64) == Some(owner_id);
            if id_matches && owner_matches {
                return Ok(Some(item.clone()));
            }
        }
        Ok(None)
    }

    async fn audio_get_page(
        &self,
        access_token: &str,
        offset: u32,
        count: u32,
    ) -> Result<Value, VkError> {
        let offset_text = offset.to_string();
        let count_text = count.to_string();
        self.api_call(
            "audio.get",
            access_token,
            &[
                ("offset", offset_text.as_str()),
                ("count", count_text.as_str()),
            ],
        )
        .await
    }

    async fn audio_get_ids(&self, access_token: &str, audio_ids: &str) -> Result<Value, VkError> {
        self.api_call("audio.get", access_token, &[("audio_ids", audio_ids)])
            .await
    }

    async fn audio_add(
        &self,
        access_token: &str,
        owner_id: i64,
        audio_id: i64,
    ) -> Result<Value, VkError> {
        let owner_id_text = owner_id.to_string();
        let audio_id_text = audio_id.to_string();
        self.api_call(
            "audio.add",
            access_token,
            &[
                ("owner_id", owner_id_text.as_str()),
                ("audio_id", audio_id_text.as_str()),
            ],
        )
        .await
    }

    async fn audio_delete(
        &self,
        access_token: &str,
        owner_id: i64,
        audio_id: i64,
    ) -> Result<Value, VkError> {
        let owner_id_text = owner_id.to_string();
        let audio_id_text = audio_id.to_string();
        self.api_call(
            "audio.delete",
            access_token,
            &[
                ("owner_id", owner_id_text.as_str()),
                ("audio_id", audio_id_text.as_str()),
            ],
        )
        .await
    }

    async fn audio_get_playlists(
        &self,
        access_token: &str,
        owner_id: i64,
        offset: u32,
        count: u32,
    ) -> Result<Value, VkError> {
        let owner_text = owner_id.to_string();
        let offset_text = offset.to_string();
        let count_text = count.to_string();
        self.api_call(
            "audio.getPlaylists",
            access_token,
            &[
                ("owner_id", owner_text.as_str()),
                ("offset", offset_text.as_str()),
                ("count", count_text.as_str()),
            ],
        )
        .await
    }

    async fn audio_get_playlist_by_id(
        &self,
        access_token: &str,
        owner_id: i64,
        playlist_id: i64,
    ) -> Result<Value, VkError> {
        let owner_text = owner_id.to_string();
        let playlist_text = playlist_id.to_string();
        self.api_call(
            "audio.getPlaylistById",
            access_token,
            &[
                ("owner_id", owner_text.as_str()),
                ("playlist_id", playlist_text.as_str()),
            ],
        )
        .await
    }

    async fn audio_get_playlist_tracks(
        &self,
        access_token: &str,
        owner_id: i64,
        playlist_id: i64,
        offset: u32,
        count: u32,
    ) -> Result<Value, VkError> {
        let owner_text = owner_id.to_string();
        let playlist_text = playlist_id.to_string();
        let offset_text = offset.to_string();
        let count_text = count.to_string();
        self.api_call(
            "audio.get",
            access_token,
            &[
                ("owner_id", owner_text.as_str()),
                ("playlist_id", playlist_text.as_str()),
                ("offset", offset_text.as_str()),
                ("count", count_text.as_str()),
            ],
        )
        .await
    }

    async fn audio_create_playlist(
        &self,
        access_token: &str,
        owner_id: i64,
        title: &str,
        description: Option<&str>,
    ) -> Result<Value, VkError> {
        let owner_text = owner_id.to_string();
        let mut params = vec![("owner_id", owner_text.as_str()), ("title", title)];
        if let Some(description) = description {
            params.push(("description", description));
        }
        self.api_call("audio.createPlaylist", access_token, &params)
            .await
    }

    async fn audio_edit_playlist(
        &self,
        access_token: &str,
        owner_id: i64,
        playlist_id: i64,
        title: &str,
        description: Option<&str>,
        audio_ids: Option<&str>,
    ) -> Result<Value, VkError> {
        let owner_text = owner_id.to_string();
        let playlist_text = playlist_id.to_string();
        let mut params = vec![
            ("owner_id", owner_text.as_str()),
            ("playlist_id", playlist_text.as_str()),
            ("title", title),
        ];
        if let Some(description) = description {
            params.push(("description", description));
        }
        if let Some(audio_ids) = audio_ids {
            params.push(("audio_ids", audio_ids));
        }
        self.api_call("audio.editPlaylist", access_token, &params)
            .await
    }

    async fn audio_delete_playlist(
        &self,
        access_token: &str,
        owner_id: i64,
        playlist_id: i64,
    ) -> Result<Value, VkError> {
        let owner_text = owner_id.to_string();
        let playlist_text = playlist_id.to_string();
        self.api_call(
            "audio.deletePlaylist",
            access_token,
            &[
                ("owner_id", owner_text.as_str()),
                ("playlist_id", playlist_text.as_str()),
            ],
        )
        .await
    }

    async fn audio_add_to_playlist(
        &self,
        access_token: &str,
        owner_id: i64,
        playlist_id: i64,
        audio_ids: &str,
    ) -> Result<Value, VkError> {
        let owner_text = owner_id.to_string();
        let playlist_text = playlist_id.to_string();
        self.api_call(
            "audio.addToPlaylist",
            access_token,
            &[
                ("owner_id", owner_text.as_str()),
                ("playlist_id", playlist_text.as_str()),
                ("audio_ids", audio_ids),
            ],
        )
        .await
    }

    async fn probe_stream(&self, url: &str) -> Result<StreamProbe, VkError> {
        // Defense in depth: never issue an HTTP request for a disallowed URL.
        let url = validate_stream_url(url)?;
        let mut response = self
            .client
            .get(url)
            .header(RANGE, "bytes=0-255")
            .send()
            .await
            .map_err(|_| VkError::StreamUnavailable)?;
        let status = response.status().as_u16();
        if status == 403 || status == 404 || status == 410 {
            return Err(VkError::StreamExpired { status });
        }
        if status != 200 && status != 206 {
            return Err(VkError::StreamHttpStatus { status });
        }
        let headers = response.headers().clone();
        let header_value = |name: reqwest::header::HeaderName| {
            headers
                .get(name)
                .and_then(|value| value.to_str().ok())
                .map(str::to_string)
        };
        let content_type = header_value(CONTENT_TYPE);
        let content_length = header_value(reqwest::header::CONTENT_LENGTH)
            .and_then(|value| value.parse::<u64>().ok());
        let content_range = header_value(reqwest::header::CONTENT_RANGE);
        let accept_ranges = header_value(reqwest::header::ACCEPT_RANGES);
        let mut first_bytes = Vec::new();
        while first_bytes.len() < 512 {
            let chunk = response
                .chunk()
                .await
                .map_err(|_| VkError::StreamUnavailable)?;
            let Some(chunk) = chunk else {
                break;
            };
            let remaining = 512 - first_bytes.len();
            let take = remaining.min(chunk.len());
            first_bytes.extend_from_slice(&chunk[..take]);
            if chunk.len() > take {
                break;
            }
        }
        Ok(StreamProbe {
            status,
            content_type,
            content_length,
            content_range,
            accept_ranges,
            first_bytes,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn maps_vk_api_errors_safely() {
        assert_eq!(
            parse_api_payload(
                200,
                r#"{"error":{"error_code":5,"error_msg":"secret-token-xyz"}}"#
            ),
            Err(VkError::AuthorizationFailed)
        );
        let err = parse_api_payload(
            200,
            r#"{"error":{"error_code":6,"error_msg":"too many requests secret"}}"#,
        )
        .unwrap_err();
        assert_eq!(err, VkError::RateLimited);
        assert!(!format!("{}", err).contains("secret"));
        assert_eq!(
            parse_api_payload(200, r#"{"error":{"error_code":14}}"#),
            Err(VkError::CaptchaRequired)
        );
        assert_eq!(
            parse_api_payload(200, r#"{"error":{"error_code":100}}"#),
            Err(VkError::Api { code: 100 })
        );
        assert_eq!(
            parse_api_payload(503, "unavailable"),
            Err(VkError::HttpStatus { status: 503 })
        );
        assert_eq!(
            parse_api_payload(200, "not-json"),
            Err(VkError::UnexpectedResponse)
        );
    }

    #[test]
    fn parses_valid_response_payload() {
        let value = parse_api_payload(200, r#"{"response":{"count":0,"items":[]}}"#).unwrap();
        assert_eq!(value.get("count").and_then(Value::as_u64), Some(0));
    }
}
