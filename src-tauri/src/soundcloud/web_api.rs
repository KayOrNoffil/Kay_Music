//! Production SoundCloud Web API v2 backend (SC-06).
//!
//! Uses the public web client id from runtime page hydration and the optional
//! `oauth_token` stored by the isolated WebView login. No secrets are exposed
//! in errors, Debug output or frontend models.

use std::sync::Arc;

use async_trait::async_trait;
use reqwest::Url;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::soundcloud::api::{SearchRequest, SoundCloudApi};
use crate::soundcloud::error::SoundCloudError;
use crate::soundcloud::http::{
    RateLimitConfig, RateLimiter, ReqwestTransport, SoundCloudClient, SoundCloudEndpoints,
    WEB_API_HOST, validate_api_url,
};
use crate::soundcloud::models::{
    SoundCloudBackendKind, SoundCloudCapabilities, SoundCloudPlaylist, SoundCloudSearchItem,
    SoundCloudSearchKind, SoundCloudSearchPage, SoundCloudTrack, SoundCloudTrackRef,
    SoundCloudUser, parse_playlist, parse_search_page, parse_track, parse_user,
};
use crate::soundcloud::web_session::WebSession;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SoundCloudLibrarySection {
    Liked,
    History,
    OwnTracks,
    Followings,
    Playlists,
    Library,
}

impl SoundCloudLibrarySection {
    pub fn parse(value: &str) -> Result<Self, SoundCloudError> {
        match value.trim().to_ascii_lowercase().as_str() {
            "liked" | "likes" => Ok(Self::Liked),
            "history" => Ok(Self::History),
            "own_tracks" | "tracks" => Ok(Self::OwnTracks),
            "followings" | "following" => Ok(Self::Followings),
            "playlists" => Ok(Self::Playlists),
            "library" => Ok(Self::Library),
            _ => Err(SoundCloudError::UnexpectedResponse),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SoundCloudLibraryPage {
    pub section: SoundCloudLibrarySection,
    pub offset: u32,
    pub limit: u32,
    pub next_offset: Option<u32>,
    pub has_more: bool,
    pub items: Vec<SoundCloudSearchItem>,
    pub skipped: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SoundCloudPlaylistDetail {
    pub playlist: SoundCloudPlaylist,
}

#[derive(Clone, PartialEq, Eq)]
pub struct ResolvedSoundCloudStream {
    pub track_id: String,
    pub uri: String,
    pub protocol: String,
    pub preset: String,
    pub is_preview: bool,
}

impl std::fmt::Debug for ResolvedSoundCloudStream {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ResolvedSoundCloudStream")
            .field("track_id", &self.track_id)
            .field("uri", &"[redacted]")
            .field("protocol", &self.protocol)
            .field("preset", &self.preset)
            .field("is_preview", &self.is_preview)
            .finish()
    }
}

pub struct WebApiRuntime {
    session: Arc<WebSession>,
    endpoints: SoundCloudEndpoints,
    client: SoundCloudClient,
}

impl std::fmt::Debug for WebApiRuntime {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("WebApiRuntime")
            .field("endpoints", &self.endpoints)
            .field("session", &"[redacted]")
            .finish()
    }
}

impl WebApiRuntime {
    pub fn new(session: Arc<WebSession>) -> Result<Self, SoundCloudError> {
        let endpoints = SoundCloudEndpoints::default();
        endpoints.validate()?;
        let transport = Arc::new(ReqwestTransport::new(session.http()));
        let limiter = RateLimiter::new(RateLimitConfig::default());
        let client = SoundCloudClient::new(transport, limiter);
        Ok(Self {
            session,
            endpoints,
            client,
        })
    }

    fn auth_headers(&self, authenticated: bool) -> Result<Vec<(String, String)>, SoundCloudError> {
        let mut headers = vec![("Accept".to_string(), "application/json".to_string())];
        if authenticated {
            let token = self
                .session
                .token()
                .ok_or(SoundCloudError::NotConnected)?;
            headers.push(("Authorization".to_string(), format!("OAuth {token}")));
        }
        Ok(headers)
    }

    fn build_url(
        &self,
        path: &str,
        query: &[(&str, &str)],
    ) -> Result<Url, SoundCloudError> {
        let base = self.endpoints.web_api_base.trim_end_matches('/');
        let mut url = Url::parse(&format!("{base}{path}"))
            .map_err(|_| SoundCloudError::InvalidUrl)?;
        {
            let mut pairs = url.query_pairs_mut();
            for (key, value) in query {
                pairs.append_pair(key, value);
            }
        }
        validate_api_url(url.as_str(), WEB_API_HOST)?;
        Ok(url)
    }

    async fn get_json_with_retry(
        &self,
        path: &str,
        query: &[(&str, &str)],
        authenticated: bool,
    ) -> Result<Value, SoundCloudError> {
        let mut client_id = self.session.client_id().await?;
        for attempt in 0..2 {
            let mut params: Vec<(&str, &str)> = query.to_vec();
            params.push(("client_id", client_id.as_str()));
            let url = self.build_url(path, &params)?;
            let headers = self.auth_headers(authenticated)?;
            match self.client.get_json(url.as_str(), &headers).await {
                Ok(value) => return Ok(value),
                Err(error)
                    if !authenticated
                        && attempt == 0
                        && matches!(
                            error,
                            SoundCloudError::AuthorizationFailed
                                | SoundCloudError::AccessDenied
                        ) =>
                {
                    client_id = self.session.refresh_client_id().await?;
                }
                Err(SoundCloudError::AuthorizationFailed) if authenticated => {
                    self.session.mark_reauth();
                    return Err(SoundCloudError::AuthorizationFailed);
                }
                Err(error) => return Err(error),
            }
        }
        Err(SoundCloudError::ClientIdUnavailable)
    }

    pub async fn me(&self) -> Result<SoundCloudUser, SoundCloudError> {
        let value = self.get_json_with_retry("/me", &[], true).await?;
        let user = parse_user(&value)?;
        self.session.mark_verified(user.clone());
        Ok(user)
    }

    async fn current_user_id(&self) -> Result<String, SoundCloudError> {
        if let Some(user) = self.session.account() {
            return Ok(user.id);
        }
        let user = self.me().await?;
        Ok(user.id)
    }

    pub async fn library_page(
        &self,
        section: SoundCloudLibrarySection,
        offset: u32,
        limit: u32,
    ) -> Result<SoundCloudLibraryPage, SoundCloudError> {
        let limit = if limit == 0 { 25 } else { limit.min(100) };
        let path = match section {
            SoundCloudLibrarySection::Liked => "/me/shortcuts/track-likes".to_string(),
            SoundCloudLibrarySection::History => "/me/play-history/tracks".to_string(),
            SoundCloudLibrarySection::OwnTracks => "/me/shortcuts/own-tracks".to_string(),
            SoundCloudLibrarySection::Followings => "/me/shortcuts/followings".to_string(),
            SoundCloudLibrarySection::Playlists => {
                let id = self.current_user_id().await?;
                format!("/users/{id}/playlists")
            }
            SoundCloudLibrarySection::Library => "/me/library/all".to_string(),
        };
        let value = self
            .get_json_with_retry(
                &path,
                &[
                    ("limit", limit.to_string().as_str()),
                    ("offset", offset.to_string().as_str()),
                ],
                true,
            )
            .await?;
        let raw_collection = value
            .get("collection")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        let raw_len = raw_collection.len() as u32;
        let mut items = Vec::new();
        let mut skipped = 0usize;
        for raw in &raw_collection {
            let parsed = match section {
                SoundCloudLibrarySection::Liked
                | SoundCloudLibrarySection::OwnTracks => {
                    parse_track(raw).map(SoundCloudSearchItem::Track)
                }
                SoundCloudLibrarySection::History => {
                    let track_value = raw.get("track").unwrap_or(raw);
                    parse_track(track_value).map(SoundCloudSearchItem::Track)
                }
                SoundCloudLibrarySection::Followings => {
                    parse_user(raw).map(SoundCloudSearchItem::User)
                }
                SoundCloudLibrarySection::Playlists => {
                    parse_playlist(raw).map(SoundCloudSearchItem::Playlist)
                }
                SoundCloudLibrarySection::Library => match raw.get("kind").and_then(Value::as_str) {
                    Some("track") => parse_track(raw).map(SoundCloudSearchItem::Track),
                    Some("user") => parse_user(raw).map(SoundCloudSearchItem::User),
                    Some("playlist") => parse_playlist(raw).map(SoundCloudSearchItem::Playlist),
                    _ => Err(SoundCloudError::UnexpectedResponse),
                },
            };
            match parsed {
                Ok(item) => items.push(item),
                Err(_) => skipped += 1,
            }
        }
        let next_href_present = value
            .get("next_href")
            .and_then(Value::as_str)
            .map(|href| !href.trim().is_empty())
            .unwrap_or(false);
        let has_more = next_href_present || raw_len >= limit;
        let next_offset = has_more.then(|| offset.saturating_add(raw_len));
        Ok(SoundCloudLibraryPage {
            section,
            offset,
            limit,
            next_offset,
            has_more,
            items,
            skipped,
        })
    }

    pub async fn playlist(&self, playlist_id: &str) -> Result<SoundCloudPlaylist, SoundCloudError> {
        let id = playlist_id
            .trim()
            .strip_prefix("soundcloud:playlists:")
            .or_else(|| playlist_id.trim().strip_prefix("soundcloud:playlist:"))
            .unwrap_or(playlist_id.trim());
        if id.is_empty() || !id.chars().all(|ch| ch.is_ascii_digit()) {
            return Err(SoundCloudError::UnexpectedResponse);
        }
        let value = self
            .get_json_with_retry(&format!("/playlists/{id}"), &[], true)
            .await?;
        parse_playlist(&value)
    }

    pub async fn track(&self, track_id: &str) -> Result<SoundCloudTrack, SoundCloudError> {
        let parsed = SoundCloudTrackRef::parse(track_id)?;
        let value = self
            .get_json_with_retry(&format!("/tracks/{}", parsed.id), &[], true)
            .await?;
        parse_track(&value)
    }

    async fn authenticated_request(
        &self,
        method: reqwest::Method,
        path: &str,
        body: Option<&str>,
    ) -> Result<u16, SoundCloudError> {
        let token = self
            .session
            .token()
            .ok_or(SoundCloudError::NotConnected)?;
        let client_id = self.session.client_id().await?;
        let mut url = self.build_url(path, &[("client_id", client_id.as_str())])?;
        let mut request = self
            .session
            .http()
            .request(method, url.as_str())
            .header("Accept", "application/json")
            .header("Authorization", format!("OAuth {token}"));
        if let Some(body) = body {
            request = request
                .header("Content-Type", "application/json")
                .body(body.to_string());
        }
        let response = request.send().await.map_err(|_| SoundCloudError::Transport)?;
        let status = response.status().as_u16();
        let retry_after = response
            .headers()
            .get("retry-after")
            .and_then(|value| value.to_str().ok())
            .and_then(|text| text.trim().parse::<u64>().ok());
        if status == 401 || status == 403 {
            if status == 401 {
                self.session.mark_reauth();
            }
            return Err(SoundCloudError::from_http_status(status, retry_after));
        }
        if !(200..300).contains(&status) {
            return Err(SoundCloudError::from_http_status(status, retry_after));
        }
        let _ = &mut url;
        Ok(status)
    }

    pub async fn set_track_like(
        &self,
        track_id: &str,
        liked: bool,
    ) -> Result<(), SoundCloudError> {
        let track = SoundCloudTrackRef::parse(track_id)?;
        let user_id = self.current_user_id().await?;
        let path = format!("/users/{user_id}/track_likes/{}", track.id);
        let method = if liked {
            reqwest::Method::PUT
        } else {
            reqwest::Method::DELETE
        };
        self.authenticated_request(method, &path, None).await?;
        Ok(())
    }

    pub async fn set_following(
        &self,
        user_id: &str,
        following: bool,
    ) -> Result<(), SoundCloudError> {
        let id = user_id.trim();
        if id.is_empty() || !id.chars().all(|ch| ch.is_ascii_digit()) {
            return Err(SoundCloudError::UnexpectedResponse);
        }
        let path = format!("/me/followings/{id}");
        let method = if following {
            reqwest::Method::PUT
        } else {
            reqwest::Method::DELETE
        };
        self.authenticated_request(method, &path, None).await?;
        Ok(())
    }

    pub async fn delete_playlist(&self, playlist_id: &str) -> Result<(), SoundCloudError> {
        let id = playlist_id
            .trim()
            .strip_prefix("soundcloud:playlists:")
            .unwrap_or(playlist_id.trim());
        if id.is_empty() || !id.chars().all(|ch| ch.is_ascii_digit()) {
            return Err(SoundCloudError::UnexpectedResponse);
        }
        self.authenticated_request(
            reqwest::Method::DELETE,
            &format!("/playlists/{id}"),
            None,
        )
        .await?;
        Ok(())
    }

    /// Resolves a playable HLS or progressive stream for a track. Returns only
    /// validated stream metadata; the URL stays in Rust and is never exposed
    /// to the frontend.
    pub async fn resolve_stream(
        &self,
        track_id: &str,
    ) -> Result<ResolvedSoundCloudStream, SoundCloudError> {
        let parsed_ref = SoundCloudTrackRef::parse(track_id)?;
        let raw = self
            .get_json_with_retry(&format!("/tracks/{}", parsed_ref.id), &[], true)
            .await?;
        let track = parse_track(&raw)?;
        if track
            .unavailable_reason
            .map(|reason| reason.as_str() == "drm_protected")
            .unwrap_or(false)
        {
            return Err(SoundCloudError::DrmProtected);
        }
        if !track.streamable || !track.can_resolve_stream {
            return Err(SoundCloudError::Unavailable {
                reason: track
                    .unavailable_reason
                    .map(|reason| reason.as_str().to_string())
                    .unwrap_or_else(|| "not_streamable".to_string()),
            });
        }
        let transcodings = raw
            .get("media")
            .and_then(|m| m.get("transcodings"))
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        let mut candidates: Vec<(i32, bool, String, String, String)> = Vec::new();
        let mut encrypted_only = false;
        for tr in &transcodings {
            let protocol = tr
                .get("format")
                .and_then(|f| f.get("protocol"))
                .and_then(Value::as_str)
                .unwrap_or("");
            let preset = tr
                .get("preset")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let url = tr
                .get("url")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            if url.is_empty() {
                continue;
            }
            let snipped = tr
                .get("snipped")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            if protocol.contains("encrypted") {
                encrypted_only = true;
                continue;
            }
            let score = match preset.as_str() {
                "aac_160k" => 50,
                "aac_96k" => 40,
                "mp3_1_0" | "mp3_0_1" => 25,
                _ if protocol == "progressive" => 20,
                _ if protocol == "hls" => 10,
                _ => 0,
            };
            if score == 0 {
                continue;
            }
            candidates.push((score + if snipped { 0 } else { 5 }, snipped, preset, protocol.to_string(), url));
        }
        if candidates.is_empty() {
            return if encrypted_only {
                Err(SoundCloudError::DrmProtected)
            } else {
                Err(SoundCloudError::Unavailable {
                    reason: "no_stream".to_string(),
                })
            };
        }
        candidates.sort_by(|a, b| b.0.cmp(&a.0));
        let mut last_error = SoundCloudError::Unavailable {
            reason: "no_stream".to_string(),
        };
        for (_score, snipped, preset, protocol, transcoding_url) in candidates {
            let url = Url::parse(&transcoding_url).map_err(|_| SoundCloudError::InvalidUrl)?;
            let host = url.host_str().unwrap_or("");
            if !host.eq_ignore_ascii_case(WEB_API_HOST) {
                continue;
            }
            let headers = self.auth_headers(true)?;
            let value = match self.client.get_json(url.as_str(), &headers).await {
                Ok(value) => value,
                Err(error) => {
                    last_error = error;
                    continue;
                }
            };
            let Some(stream_url) = value.get("url").and_then(Value::as_str) else {
                continue;
            };
            let parsed = match Url::parse(stream_url) {
                Ok(parsed) => parsed,
                Err(_) => continue,
            };
            let host = parsed.host_str().unwrap_or("").to_ascii_lowercase();
            let allowed = [
                "playback.media-streaming.soundcloud.cloud",
                "cf-media.sndcdn.com",
                "cf-hls-media.sndcdn.com",
                "cf-preview-media.sndcdn.com",
            ];
            if !allowed.iter().any(|candidate| host == *candidate)
                || parsed.scheme() != "https"
            {
                continue;
            }
            let is_preview = snipped || track.is_preview || track.policy.as_deref() == Some("SNIP");
            return Ok(ResolvedSoundCloudStream {
                track_id: parsed_ref.id,
                uri: stream_url.to_string(),
                protocol,
                preset,
                is_preview,
            });
        }
        Err(last_error)
    }
}

#[async_trait]
impl SoundCloudApi for WebApiRuntime {
    fn backend_kind(&self) -> SoundCloudBackendKind {
        SoundCloudBackendKind::Unofficial
    }

    fn capabilities(&self) -> SoundCloudCapabilities {
        SoundCloudCapabilities::web_v2()
    }

    async fn search(&self, request: &SearchRequest) -> Result<SoundCloudSearchPage, SoundCloudError> {
        if request.query.trim().is_empty() {
            return Err(SoundCloudError::EmptyQuery);
        }
        let path = match request.kind {
            SoundCloudSearchKind::Tracks => "/search/tracks",
            SoundCloudSearchKind::Users => "/search/users",
            SoundCloudSearchKind::Playlists => "/search/playlists",
            SoundCloudSearchKind::Albums => "/search/albums",
        };
        let value = self
            .get_json_with_retry(
                path,
                &[
                    ("q", request.query.as_str()),
                    ("limit", request.limit.to_string().as_str()),
                    ("offset", request.offset.to_string().as_str()),
                ],
                false,
            )
            .await?;
        parse_search_page(
            request.kind,
            &value,
            &request.query,
            request.offset,
            request.limit,
            SoundCloudBackendKind::Unofficial,
        )
    }
}
