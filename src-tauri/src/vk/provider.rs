//! Isolated read-only VK provider.
//!
//! Responsibilities:
//!   * search: `audio.search` -> normalized `VkSearchPage`;
//!   * resolve_stream: `audio.getById` -> fresh URL -> HTTPS/domain
//!     validation -> HTTP probe -> format classification -> `ResolvedStream`;
//!   * stale URL refresh: a single re-resolve on HTTP 403/404/410;
//!   * token refresh: one forced `web_token` refresh on VK auth errors.
//!
//! All HTTP/token operations are asynchronous (`async fn`) and run on the
//! caller's Tokio/Tauri runtime: no blocking HTTP client, no nested runtime.
//! The provider does not touch Player Core, queues, GStreamer, KINETIC,
//! libraries or UI state.

use std::sync::Arc;

use serde_json::Value;

use crate::vk::actions::{parse_add_response, parse_delete_response};
use crate::vk::api::{HttpVkApi, VkApi};
use crate::vk::build_http_client;
use crate::vk::error::VkError;
use crate::vk::models::{
    ResolvedStream, VK_PROVIDER_ID, VkLibraryPage, VkPlaylistInfo, VkPlaylistPage, VkSearchPage,
    VkTrack, VkTrackRef, classify_stream, parse_audio_item, parse_audio_page, parse_playlist_item,
    parse_playlist_page, parse_search_page, validate_stream_url,
};
use crate::vk::session::{VkSessionManager, VkSessionProvider};

const MAX_STREAM_RESOLVE_ATTEMPTS: u32 = 2;

fn action_accepted(response: &Value) -> bool {
    match response {
        Value::Bool(accepted) => *accepted,
        Value::Number(number) => number.as_i64() == Some(1),
        Value::Object(object) => {
            object.get("success").and_then(Value::as_bool) == Some(true)
                || object.get("audio_ids").and_then(Value::as_array).is_some()
        }
        Value::Array(items) => !items.is_empty(),
        _ => false,
    }
}

fn parse_playlist_created(response: &Value) -> Result<VkPlaylistInfo, VkError> {
    if response.is_object() {
        return parse_playlist_item(response);
    }
    Err(VkError::UnexpectedResponse)
}

/// Result of adding a source track into the current user's My Music.
#[derive(Debug, Clone)]
pub struct VkLibraryAddResult {
    pub source_ref: VkTrackRef,
    pub new_ref: VkTrackRef,
    pub track: VkTrack,
}

/// Result of removing an audio entry from My Music.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VkLibraryDeleteResult {
    pub removed_audio_ids: Vec<String>,
}

pub struct VkProvider {
    api: Arc<dyn VkApi>,
    session: Arc<dyn VkSessionProvider>,
}

impl VkProvider {
    /// Builds a provider with explicit transports (used by tests and future
    /// dependency injection).
    pub fn new(api: Arc<dyn VkApi>, session: Arc<dyn VkSessionProvider>) -> Self {
        Self { api, session }
    }

    /// Production constructor: reuses the VK-WEB-02 Secret Service session
    /// and creates a shared async rustls-backed HTTP client.
    pub fn from_keyring() -> Result<Self, VkError> {
        let client = build_http_client()?;
        let api = Arc::new(HttpVkApi::new(client.clone()));
        let session = Arc::new(VkSessionManager::new(client));
        Ok(Self::new(api, session))
    }

    async fn authorized_search(&self, query: &str, offset: u32) -> Result<Value, VkError> {
        let access = self.session.token(false).await?;
        match self.api.audio_search(&access, query, offset).await {
            Err(error) if error.is_authorization() => {
                let refreshed = self.session.token(true).await?;
                self.api.audio_search(&refreshed, query, offset).await
            }
            other => other,
        }
    }

    async fn authorized_library_page(&self, offset: u32, count: u32) -> Result<Value, VkError> {
        let access = self.session.token(false).await?;
        match self.api.audio_get_page(&access, offset, count).await {
            Err(error) if error.is_authorization() => {
                let refreshed = self.session.token(true).await?;
                self.api.audio_get_page(&refreshed, offset, count).await
            }
            other => other,
        }
    }

    async fn authorized_get_ids(&self, audio_ids: &str) -> Result<Value, VkError> {
        let access = self.session.token(false).await?;
        match self.api.audio_get_ids(&access, audio_ids).await {
            Err(error) if error.is_authorization() => {
                let refreshed = self.session.token(true).await?;
                self.api.audio_get_ids(&refreshed, audio_ids).await
            }
            other => other,
        }
    }

    async fn authorized_add(&self, track_ref: &VkTrackRef) -> Result<Value, VkError> {
        let access = self.session.token(false).await?;
        match self
            .api
            .audio_add(&access, track_ref.owner_id, track_ref.audio_id)
            .await
        {
            Err(error) if error.is_authorization() => {
                let refreshed = self.session.token(true).await?;
                self.api
                    .audio_add(&refreshed, track_ref.owner_id, track_ref.audio_id)
                    .await
            }
            other => other,
        }
    }

    async fn authorized_delete(&self, track_ref: &VkTrackRef) -> Result<Value, VkError> {
        let access = self.session.token(false).await?;
        match self
            .api
            .audio_delete(&access, track_ref.owner_id, track_ref.audio_id)
            .await
        {
            Err(error) if error.is_authorization() => {
                let refreshed = self.session.token(true).await?;
                self.api
                    .audio_delete(&refreshed, track_ref.owner_id, track_ref.audio_id)
                    .await
            }
            other => other,
        }
    }

    async fn authorized_playlists_page(
        &self,
        owner_id: i64,
        offset: u32,
        count: u32,
    ) -> Result<Value, VkError> {
        let access = self.session.token(false).await?;
        match self
            .api
            .audio_get_playlists(&access, owner_id, offset, count)
            .await
        {
            Err(error) if error.is_authorization() => {
                let refreshed = self.session.token(true).await?;
                self.api
                    .audio_get_playlists(&refreshed, owner_id, offset, count)
                    .await
            }
            other => other,
        }
    }

    async fn authorized_playlist_tracks(
        &self,
        owner_id: i64,
        playlist_id: i64,
        offset: u32,
        count: u32,
    ) -> Result<Value, VkError> {
        let access = self.session.token(false).await?;
        match self
            .api
            .audio_get_playlist_tracks(&access, owner_id, playlist_id, offset, count)
            .await
        {
            Err(error) if error.is_authorization() => {
                let refreshed = self.session.token(true).await?;
                self.api
                    .audio_get_playlist_tracks(&refreshed, owner_id, playlist_id, offset, count)
                    .await
            }
            other => other,
        }
    }

    async fn authorized_create_playlist(
        &self,
        owner_id: i64,
        title: &str,
        description: Option<&str>,
    ) -> Result<Value, VkError> {
        let access = self.session.token(false).await?;
        match self
            .api
            .audio_create_playlist(&access, owner_id, title, description)
            .await
        {
            Err(error) if error.is_authorization() => {
                let refreshed = self.session.token(true).await?;
                self.api
                    .audio_create_playlist(&refreshed, owner_id, title, description)
                    .await
            }
            other => other,
        }
    }

    async fn authorized_edit_playlist(
        &self,
        owner_id: i64,
        playlist_id: i64,
        title: &str,
        description: Option<&str>,
        audio_ids: Option<&str>,
    ) -> Result<Value, VkError> {
        let access = self.session.token(false).await?;
        match self
            .api
            .audio_edit_playlist(
                &access,
                owner_id,
                playlist_id,
                title,
                description,
                audio_ids,
            )
            .await
        {
            Err(error) if error.is_authorization() => {
                let refreshed = self.session.token(true).await?;
                self.api
                    .audio_edit_playlist(
                        &refreshed,
                        owner_id,
                        playlist_id,
                        title,
                        description,
                        audio_ids,
                    )
                    .await
            }
            other => other,
        }
    }

    async fn authorized_delete_playlist(
        &self,
        owner_id: i64,
        playlist_id: i64,
    ) -> Result<Value, VkError> {
        let access = self.session.token(false).await?;
        match self
            .api
            .audio_delete_playlist(&access, owner_id, playlist_id)
            .await
        {
            Err(error) if error.is_authorization() => {
                let refreshed = self.session.token(true).await?;
                self.api
                    .audio_delete_playlist(&refreshed, owner_id, playlist_id)
                    .await
            }
            other => other,
        }
    }

    async fn authorized_add_to_playlist(
        &self,
        owner_id: i64,
        playlist_id: i64,
        audio_ids: &str,
    ) -> Result<Value, VkError> {
        let access = self.session.token(false).await?;
        match self
            .api
            .audio_add_to_playlist(&access, owner_id, playlist_id, audio_ids)
            .await
        {
            Err(error) if error.is_authorization() => {
                let refreshed = self.session.token(true).await?;
                self.api
                    .audio_add_to_playlist(&refreshed, owner_id, playlist_id, audio_ids)
                    .await
            }
            other => other,
        }
    }

    async fn authorized_playlist_by_id(
        &self,
        owner_id: i64,
        playlist_id: i64,
    ) -> Result<Value, VkError> {
        let access = self.session.token(false).await?;
        match self
            .api
            .audio_get_playlist_by_id(&access, owner_id, playlist_id)
            .await
        {
            Err(error) if error.is_authorization() => {
                let refreshed = self.session.token(true).await?;
                self.api
                    .audio_get_playlist_by_id(&refreshed, owner_id, playlist_id)
                    .await
            }
            other => other,
        }
    }

    async fn authorized_get_by_id(&self, track_ref: &VkTrackRef) -> Result<Option<Value>, VkError> {
        let access = self.session.token(false).await?;
        match self
            .api
            .audio_get_by_id(&access, track_ref.owner_id, track_ref.audio_id)
            .await
        {
            Err(error) if error.is_authorization() => {
                let refreshed = self.session.token(true).await?;
                self.api
                    .audio_get_by_id(&refreshed, track_ref.owner_id, track_ref.audio_id)
                    .await
            }
            other => other,
        }
    }

    /// Read-only audio search.
    pub async fn search(&self, query: &str, offset: u32) -> Result<VkSearchPage, VkError> {
        let query = query.trim();
        if query.is_empty() {
            return Err(VkError::EmptyQuery);
        }
        let response = self.authorized_search(query, offset).await?;
        parse_search_page(&response, offset)
    }

    /// Read-only page of the current user's personal VK audio library
    /// (`audio.get`). No stream URLs are persisted by callers.
    pub async fn library_page(&self, offset: u32, count: u32) -> Result<VkLibraryPage, VkError> {
        let response = self.authorized_library_page(offset, count).await?;
        parse_audio_page(&response, offset)
    }

    /// Read-only membership/metadata lookup for specific audio ids from the
    /// current user's My Music (`audio.get?audio_ids=...`).
    pub async fn library_items_by_audio_ids(
        &self,
        audio_ids: &[i64],
    ) -> Result<VkLibraryPage, VkError> {
        if audio_ids.is_empty() {
            return Ok(VkLibraryPage {
                total: Some(0),
                offset: 0,
                tracks: Vec::new(),
                skipped: 0,
            });
        }
        let joins = audio_ids
            .iter()
            .filter(|id| **id > 0)
            .map(|id| id.to_string())
            .collect::<Vec<_>>()
            .join(",");
        if joins.is_empty() {
            return Ok(VkLibraryPage {
                total: Some(0),
                offset: 0,
                tracks: Vec::new(),
                skipped: 0,
            });
        }
        let response = self.authorized_get_ids(&joins).await?;
        parse_audio_page(&response, 0)
    }

    /// True if this exact `owner_id:audio_id` entry is currently returned by
    /// VK's My Music (`audio.get?audio_ids=<audio_id>`).
    pub async fn library_contains_exact(&self, track_ref: &VkTrackRef) -> Result<bool, VkError> {
        let page = self
            .library_items_by_audio_ids(&[track_ref.audio_id])
            .await?;
        Ok(page
            .tracks
            .iter()
            .any(|track| track.track_ref == *track_ref))
    }

    /// Adds a source track to the user's My Music via `audio.add`.
    ///
    /// VK creates a new library copy with its own `new_owner_id:new_audio_id`;
    /// the returned track metadata/ref describes that copy. VK itself is not
    /// idempotent (a repeated `audio.add` creates a duplicate copy), so callers
    /// MUST check local collection state/pending operations before calling.
    pub async fn add_to_library(
        &self,
        source_ref: &VkTrackRef,
    ) -> Result<VkLibraryAddResult, VkError> {
        let response = self.authorized_add(source_ref).await?;
        let parsed = parse_add_response(&response)?;
        let page = self
            .library_items_by_audio_ids(&[parsed.new_audio_id])
            .await?;
        let mut track = page.tracks.into_iter().find(|track| {
            track.track_ref.audio_id == parsed.new_audio_id
                && parsed
                    .new_owner_id
                    .map(|owner| track.track_ref.owner_id == owner)
                    .unwrap_or(true)
        });
        let new_ref = if let Some(track) = track.as_ref() {
            track.track_ref
        } else if let Some(owner_id) = parsed.new_owner_id {
            VkTrackRef::new(owner_id, parsed.new_audio_id)?
        } else {
            return Err(VkError::UnexpectedResponse);
        };
        if track.is_none() {
            if let Some(item) = self.authorized_get_by_id(&new_ref).await? {
                track = Some(parse_audio_item(&item)?);
            } else if let Some(item) = self.authorized_get_by_id(source_ref).await? {
                let mut fallback = parse_audio_item(&item)?;
                fallback.track_ref = new_ref;
                fallback.id = new_ref.to_string();
                fallback.can_resolve_stream = true;
                track = Some(fallback);
            } else {
                return Err(VkError::TrackNotFound);
            }
        }
        let mut track = track.ok_or(VkError::UnexpectedResponse)?;
        if track.track_ref != new_ref {
            track.track_ref = new_ref;
            track.id = new_ref.to_string();
        }
        Ok(VkLibraryAddResult {
            source_ref: *source_ref,
            new_ref,
            track,
        })
    }

    /// Removes one My-Music entry (`audio.delete`). Callers pass the stored
    /// library copy ref and must have explicit user confirmation.
    pub async fn delete_from_library(
        &self,
        target_ref: &VkTrackRef,
    ) -> Result<VkLibraryDeleteResult, VkError> {
        let response = self.authorized_delete(target_ref).await?;
        let parsed = parse_delete_response(&response)?;
        if !parsed.accepted {
            return Err(VkError::ActionFailed);
        }
        Ok(VkLibraryDeleteResult {
            removed_audio_ids: parsed.removed_audio_ids,
        })
    }

    /// Current VK account user id from the shared web session.
    pub async fn current_user_id(&self) -> Result<i64, VkError> {
        self.session
            .user_id()
            .await?
            .ok_or(VkError::UnexpectedResponse)
    }

    /// Read-only page of the user's/followed VK playlists.
    pub async fn playlists_page(
        &self,
        owner_id: i64,
        offset: u32,
        count: u32,
    ) -> Result<VkPlaylistPage, VkError> {
        let response = self
            .authorized_playlists_page(owner_id, offset, count)
            .await?;
        parse_playlist_page(&response, offset)
    }

    /// Read-only playlist metadata for one VK playlist.
    pub async fn playlist_by_id(
        &self,
        owner_id: i64,
        playlist_id: i64,
    ) -> Result<VkPlaylistInfo, VkError> {
        let response = self
            .authorized_playlist_by_id(owner_id, playlist_id)
            .await?;
        parse_playlist_item(&response)
    }

    /// Read-only page of tracks inside one VK playlist.
    pub async fn playlist_tracks_page(
        &self,
        owner_id: i64,
        playlist_id: i64,
        offset: u32,
        count: u32,
    ) -> Result<VkLibraryPage, VkError> {
        let response = self
            .authorized_playlist_tracks(owner_id, playlist_id, offset, count)
            .await?;
        parse_audio_page(&response, offset)
    }

    /// Create a new empty VK playlist owned by the current user.
    pub async fn create_playlist(
        &self,
        title: &str,
        description: Option<&str>,
    ) -> Result<VkPlaylistInfo, VkError> {
        let owner_id = self.current_user_id().await?;
        let response = self
            .authorized_create_playlist(owner_id, title, description)
            .await?;
        parse_playlist_created(&response)
    }

    /// Edit title/description and optionally replace the ordered audio list.
    pub async fn edit_playlist(
        &self,
        owner_id: i64,
        playlist_id: i64,
        title: &str,
        description: Option<&str>,
        audio_ids: Option<&str>,
    ) -> Result<(), VkError> {
        let response = self
            .authorized_edit_playlist(owner_id, playlist_id, title, description, audio_ids)
            .await?;
        if action_accepted(&response) {
            Ok(())
        } else {
            Err(VkError::ActionFailed)
        }
    }

    /// Delete a VK playlist (explicit confirmed user action only).
    pub async fn delete_playlist(&self, owner_id: i64, playlist_id: i64) -> Result<(), VkError> {
        let response = self
            .authorized_delete_playlist(owner_id, playlist_id)
            .await?;
        if action_accepted(&response) {
            Ok(())
        } else {
            Err(VkError::ActionFailed)
        }
    }

    /// Append one or more source tracks to a VK playlist.
    pub async fn add_to_playlist(
        &self,
        owner_id: i64,
        playlist_id: i64,
        tracks: &[VkTrackRef],
    ) -> Result<(), VkError> {
        if tracks.is_empty() {
            return Err(VkError::InvalidTrackRef);
        }
        let audio_ids = tracks
            .iter()
            .map(VkTrackRef::vk_audios_param)
            .collect::<Vec<_>>()
            .join(",");
        let response = self
            .authorized_add_to_playlist(owner_id, playlist_id, &audio_ids)
            .await?;
        if action_accepted(&response) {
            Ok(())
        } else {
            Err(VkError::ActionFailed)
        }
    }

    /// Resolves a stream from a canonical `owner_id:audio_id` track id.
    pub async fn resolve_stream_by_id(&self, track_id: &str) -> Result<ResolvedStream, VkError> {
        let track_ref = VkTrackRef::parse(track_id)?;
        self.resolve_stream(&track_ref).await
    }

    /// Resolves a fresh stream URL. If the freshly issued URL answers
    /// 403/404/410, the URL is re-resolved once through read-only
    /// `audio.getById`; no further retries are attempted.
    pub async fn resolve_stream(&self, track_ref: &VkTrackRef) -> Result<ResolvedStream, VkError> {
        let mut last_error = None;
        for attempt in 0..MAX_STREAM_RESOLVE_ATTEMPTS {
            match self.resolve_stream_once(track_ref).await {
                Ok(stream) => return Ok(stream),
                Err(error)
                    if error.is_expired_stream() && attempt + 1 < MAX_STREAM_RESOLVE_ATTEMPTS =>
                {
                    last_error = Some(error);
                }
                Err(error) => return Err(error),
            }
        }
        Err(last_error.unwrap_or(VkError::Internal))
    }

    async fn resolve_stream_once(&self, track_ref: &VkTrackRef) -> Result<ResolvedStream, VkError> {
        let item = self.authorized_get_by_id(track_ref).await?;
        let Some(item) = item else {
            return Err(VkError::TrackNotFound);
        };
        let track = parse_audio_item(&item)?;
        let raw_url = item
            .get("url")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|url| !url.is_empty())
            .ok_or(VkError::StreamUnavailable)?
            .to_string();
        let validated = validate_stream_url(&raw_url)?;
        let probe = self.api.probe_stream(validated.as_str()).await?;
        if probe.status != 200 && probe.status != 206 {
            return Err(VkError::from_stream_http_status(probe.status));
        }
        let format = classify_stream(validated.path(), &probe)?;
        Ok(ResolvedStream {
            provider_id: VK_PROVIDER_ID.to_string(),
            track_id: track.id.clone(),
            uri: raw_url,
            format,
            content_type: probe.content_type.clone(),
            track,
        })
    }
}
