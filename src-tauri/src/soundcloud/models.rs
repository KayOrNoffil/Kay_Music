//! Normalized SoundCloud catalog models and defensive JSON parsers.
//!
//! Raw API JSON never reaches the frontend. Parsers tolerate missing optional
//! fields, skip malformed collection items (counting them) and never invent
//! metadata that is absent from the response.

use std::fmt;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::soundcloud::error::SoundCloudError;
use crate::soundcloud::http::{
    OFFICIAL_API_HOST, WEB_API_HOST, validate_api_url,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SoundCloudSearchKind {
    Tracks,
    Users,
    Playlists,
    Albums,
}

impl SoundCloudSearchKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Tracks => "tracks",
            Self::Users => "users",
            Self::Playlists => "playlists",
            Self::Albums => "albums",
        }
    }

    pub fn parse(value: &str) -> Result<Self, SoundCloudError> {
        match value.trim().to_ascii_lowercase().as_str() {
            "tracks" | "track" => Ok(Self::Tracks),
            "users" | "user" | "artists" | "artist" => Ok(Self::Users),
            "playlists" | "playlist" => Ok(Self::Playlists),
            "albums" | "album" => Ok(Self::Albums),
            _ => Err(SoundCloudError::UnexpectedResponse),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SoundCloudBackendKind {
    Official,
    Unofficial,
}

impl SoundCloudBackendKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Official => "official",
            Self::Unofficial => "unofficial",
        }
    }

    fn expected_api_host(self) -> &'static str {
        match self {
            Self::Official => OFFICIAL_API_HOST,
            Self::Unofficial => WEB_API_HOST,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SoundCloudUnavailableReason {
    Blocked,
    DrmProtected,
    PreviewOnly,
    NotStreamable,
    Region,
    Removed,
}

impl SoundCloudUnavailableReason {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Blocked => "blocked",
            Self::DrmProtected => "drm_protected",
            Self::PreviewOnly => "preview_only",
            Self::NotStreamable => "not_streamable",
            Self::Region => "region",
            Self::Removed => "removed",
        }
    }
}

/// Stable track reference: `sc:<id>`, `<id>` or `soundcloud:tracks:<id>`.
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct SoundCloudTrackRef {
    pub id: String,
}

impl SoundCloudTrackRef {
    pub fn parse(input: &str) -> Result<Self, SoundCloudError> {
        let trimmed = input.trim();
        let raw = trimmed
            .strip_prefix("sc:")
            .or_else(|| trimmed.strip_prefix("soundcloud:tracks:"))
            .unwrap_or(trimmed);
        if raw.is_empty() || !raw.chars().all(|ch| ch.is_ascii_digit()) {
            return Err(SoundCloudError::InvalidTrackRef);
        }
        if raw == "0" || raw.starts_with('0') {
            return Err(SoundCloudError::InvalidTrackRef);
        }
        Ok(Self { id: raw.to_string() })
    }

    pub fn display_path(&self) -> String {
        format!("sc:{}", self.id)
    }

    pub fn urn(&self) -> String {
        format!("soundcloud:tracks:{}", self.id)
    }
}

impl fmt::Display for SoundCloudTrackRef {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.display_path())
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct SoundCloudTrackStats {
    pub playback_count: Option<u64>,
    pub likes_count: Option<u64>,
    pub reposts_count: Option<u64>,
    pub comment_count: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SoundCloudTrack {
    pub id: String,
    pub urn: String,
    pub title: String,
    pub artist: Option<String>,
    pub uploader_name: Option<String>,
    pub uploader_id: Option<String>,
    pub album: Option<String>,
    pub duration_ms: Option<u64>,
    pub playable_duration_ms: Option<u64>,
    pub is_preview: bool,
    pub streamable: bool,
    pub policy: Option<String>,
    pub monetization_model: Option<String>,
    pub access: Option<String>,
    pub genre: Option<String>,
    pub description: Option<String>,
    pub tags: Vec<String>,
    pub release_date: Option<String>,
    pub release_year: Option<u32>,
    pub created_at: Option<String>,
    pub artwork_url: Option<String>,
    pub permalink_url: Option<String>,
    pub isrc: Option<String>,
    pub explicit: Option<bool>,
    pub stats: Option<SoundCloudTrackStats>,
    pub can_resolve_stream: bool,
    pub unavailable_reason: Option<SoundCloudUnavailableReason>,
}

impl SoundCloudTrack {
    pub fn display_path(&self) -> String {
        format!("sc:{}", self.id)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SoundCloudUser {
    pub id: String,
    pub urn: String,
    pub username: String,
    pub full_name: Option<String>,
    pub permalink_url: Option<String>,
    pub avatar_url: Option<String>,
    pub description: Option<String>,
    pub followers_count: Option<u64>,
    pub track_count: Option<u64>,
    pub playlist_count: Option<u64>,
    pub city: Option<String>,
    pub country_code: Option<String>,
    pub verified: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SoundCloudPlaylistTrack {
    pub position: u32,
    pub track: SoundCloudTrack,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SoundCloudPlaylist {
    pub id: String,
    pub urn: String,
    pub title: String,
    pub description: Option<String>,
    pub owner_name: Option<String>,
    pub owner_id: Option<String>,
    pub is_album: bool,
    pub track_count: Option<u64>,
    pub duration_ms: Option<u64>,
    pub genre: Option<String>,
    pub release_date: Option<String>,
    pub artwork_url: Option<String>,
    pub permalink_url: Option<String>,
    pub tracks: Vec<SoundCloudPlaylistTrack>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "result_type", content = "data", rename_all = "snake_case")]
pub enum SoundCloudSearchItem {
    Track(SoundCloudTrack),
    User(SoundCloudUser),
    Playlist(SoundCloudPlaylist),
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SoundCloudSearchPage {
    pub kind: SoundCloudSearchKind,
    pub query: String,
    pub offset: u32,
    pub limit: u32,
    pub total: Option<u64>,
    pub next_offset: Option<u32>,
    pub has_more: bool,
    pub source: SoundCloudBackendKind,
    pub items: Vec<SoundCloudSearchItem>,
    pub skipped: usize,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct SoundCloudCapabilities {
    pub search_tracks: bool,
    pub search_users: bool,
    pub search_playlists: bool,
    pub search_albums: bool,
}

impl SoundCloudCapabilities {
    pub fn official() -> Self {
        Self {
            search_tracks: true,
            search_users: true,
            search_playlists: true,
            // Official OpenAPI has no dedicated album search endpoint; albums
            // are a playlist subtype and are not promised here.
            search_albums: false,
        }
    }

    pub fn web_v2() -> Self {
        Self {
            search_tracks: true,
            search_users: true,
            search_playlists: true,
            search_albums: true,
        }
    }
}

fn opt_string(object: &serde_json::Map<String, Value>, key: &str) -> Option<String> {
    object
        .get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|text| !text.is_empty())
        .map(str::to_string)
}

fn nested_string(value: &Value, path: &[&str]) -> Option<String> {
    let mut current = value;
    for key in path {
        current = current.get(*key)?;
    }
    current
        .as_str()
        .map(str::trim)
        .filter(|text| !text.is_empty())
        .map(str::to_string)
}

fn nested_u64(value: &Value, path: &[&str]) -> Option<u64> {
    let mut current = value;
    for key in path {
        current = current.get(*key)?;
    }
    value_to_u64(current)
}

fn value_to_u64(value: &Value) -> Option<u64> {
    value.as_u64().or_else(|| {
        value
            .as_i64()
            .filter(|number| *number >= 0)
            .map(|number| number as u64)
    })
}

fn value_to_id(value: &Value) -> Option<String> {
    if let Some(text) = value.as_str() {
        let trimmed = text.trim();
        if !trimmed.is_empty() {
            return Some(trimmed.to_string());
        }
    }
    value_to_u64(value).map(|id| id.to_string())
}

fn parse_stats(object: &serde_json::Map<String, Value>) -> Option<SoundCloudTrackStats> {
    if object.get("reveal_stats").and_then(Value::as_bool) == Some(false) {
        return None;
    }
    let stats = SoundCloudTrackStats {
        playback_count: object.get("playback_count").and_then(value_to_u64),
        likes_count: object
            .get("likes_count")
            .and_then(value_to_u64)
            .or_else(|| object.get("favoritings_count").and_then(value_to_u64)),
        reposts_count: object.get("reposts_count").and_then(value_to_u64),
        comment_count: object.get("comment_count").and_then(value_to_u64),
    };
    if stats.playback_count.is_none()
        && stats.likes_count.is_none()
        && stats.reposts_count.is_none()
        && stats.comment_count.is_none()
    {
        None
    } else {
        Some(stats)
    }
}

fn parse_tags(object: &serde_json::Map<String, Value>) -> Vec<String> {
    object
        .get("tag_list")
        .and_then(Value::as_str)
        .map(|raw| {
            let mut tags = Vec::new();
            for tag in raw.split(',') {
                let tag = tag.trim();
                if !tag.is_empty() && !tags.iter().any(|existing| existing == tag) {
                    tags.push(tag.to_string());
                }
            }
            tags
        })
        .unwrap_or_default()
}

fn parse_release_year(object: &serde_json::Map<String, Value>) -> Option<u32> {
    if let Some(year) = object.get("release_year").and_then(value_to_u64) {
        if year <= 9999 {
            return Some(year as u32);
        }
    }
    let release_date = object.get("release_date").and_then(Value::as_str)?;
    let prefix = release_date.get(0..4)?;
    let year = prefix.parse::<u32>().ok()?;
    (1000..=9999).contains(&year).then_some(year)
}

struct TranscodingSummary {
    any: bool,
    clear: usize,
    clear_full: usize,
    encrypted: usize,
}

fn summarize_transcodings(object: &serde_json::Map<String, Value>) -> TranscodingSummary {
    let mut summary = TranscodingSummary {
        any: false,
        clear: 0,
        clear_full: 0,
        encrypted: 0,
    };
    let Some(items) = object
        .get("media")
        .and_then(|media| media.get("transcodings"))
        .and_then(Value::as_array)
    else {
        return summary;
    };
    for item in items {
        summary.any = true;
        let protocol = item
            .get("format")
            .and_then(|format| format.get("protocol"))
            .and_then(Value::as_str)
            .unwrap_or_default();
        let snipped = item.get("snipped").and_then(Value::as_bool).unwrap_or(false);
        if protocol.contains("encrypted") {
            summary.encrypted += 1;
        } else {
            summary.clear += 1;
            if !snipped {
                summary.clear_full += 1;
            }
        }
    }
    summary
}

/// Parses one raw SoundCloud track object. Missing optional fields stay
/// `None`; a missing id/title is a malformed item.
pub fn parse_track(value: &Value) -> Result<SoundCloudTrack, SoundCloudError> {
    let object = value.as_object().ok_or(SoundCloudError::UnexpectedResponse)?;
    let id = object
        .get("id")
        .and_then(value_to_id)
        .or_else(|| object.get("urn").and_then(value_to_id))
        .ok_or(SoundCloudError::UnexpectedResponse)?;
    let title = opt_string(object, "title").ok_or(SoundCloudError::UnexpectedResponse)?;
    let urn = opt_string(object, "urn").unwrap_or_else(|| format!("soundcloud:tracks:{id}"));
    let uploader_name = nested_string(value, &["user", "username"]);
    let uploader_id = nested_u64(value, &["user", "id"]).map(|id| id.to_string());
    let artist = opt_string(object, "metadata_artist")
        .or_else(|| nested_string(value, &["publisher_metadata", "artist"]))
        .or_else(|| uploader_name.clone());
    let album = opt_string(object, "album")
        .or_else(|| nested_string(value, &["publisher_metadata", "album_title"]));
    let policy = opt_string(object, "policy").map(|text| text.to_uppercase());
    let access = opt_string(object, "access").map(|text| text.to_lowercase());
    let streamable = object
        .get("streamable")
        .and_then(Value::as_bool)
        .unwrap_or(true);
    let duration_ms = object
        .get("full_duration")
        .and_then(value_to_u64)
        .or_else(|| object.get("duration").and_then(value_to_u64));
    let playable_duration_ms = object.get("duration").and_then(value_to_u64);
    let summary = summarize_transcodings(object);

    let mut is_preview = policy.as_deref() == Some("SNIP") || access.as_deref() == Some("preview");
    if summary.any && summary.clear > 0 && summary.clear_full == 0 {
        is_preview = true;
    }

    let mut can_resolve_stream = true;
    let mut unavailable_reason = None;
    if access.as_deref() == Some("blocked") || policy.as_deref() == Some("BLOCK") {
        can_resolve_stream = false;
        unavailable_reason = Some(SoundCloudUnavailableReason::Blocked);
    } else if !streamable {
        can_resolve_stream = false;
        unavailable_reason = Some(SoundCloudUnavailableReason::NotStreamable);
    } else if summary.any && summary.clear == 0 && summary.encrypted > 0 {
        can_resolve_stream = false;
        unavailable_reason = Some(SoundCloudUnavailableReason::DrmProtected);
    } else if is_preview {
        unavailable_reason = Some(SoundCloudUnavailableReason::PreviewOnly);
        if summary.any && summary.clear == 0 {
            can_resolve_stream = false;
        }
    }

    let explicit = object
        .get("publisher_metadata")
        .and_then(|publisher| publisher.get("explicit"))
        .and_then(Value::as_bool)
        .or_else(|| object.get("explicit").and_then(Value::as_bool));

    Ok(SoundCloudTrack {
        id,
        urn,
        title,
        artist,
        uploader_name,
        uploader_id,
        album,
        duration_ms,
        playable_duration_ms,
        is_preview,
        streamable,
        policy,
        monetization_model: opt_string(object, "monetization_model"),
        access,
        genre: opt_string(object, "genre"),
        description: opt_string(object, "description"),
        tags: parse_tags(object),
        release_date: opt_string(object, "release_date"),
        release_year: parse_release_year(object),
        created_at: opt_string(object, "created_at"),
        artwork_url: opt_string(object, "artwork_url"),
        permalink_url: opt_string(object, "permalink_url"),
        isrc: opt_string(object, "isrc"),
        explicit,
        stats: parse_stats(object),
        can_resolve_stream,
        unavailable_reason,
    })
}

pub fn parse_user(value: &Value) -> Result<SoundCloudUser, SoundCloudError> {
    let object = value.as_object().ok_or(SoundCloudError::UnexpectedResponse)?;
    let id = object
        .get("id")
        .and_then(value_to_id)
        .or_else(|| object.get("urn").and_then(value_to_id))
        .ok_or(SoundCloudError::UnexpectedResponse)?;
    let username =
        opt_string(object, "username").ok_or(SoundCloudError::UnexpectedResponse)?;
    let urn = opt_string(object, "urn").unwrap_or_else(|| format!("soundcloud:users:{id}"));
    Ok(SoundCloudUser {
        id,
        urn,
        username,
        full_name: opt_string(object, "full_name"),
        permalink_url: opt_string(object, "permalink_url"),
        avatar_url: opt_string(object, "avatar_url"),
        description: opt_string(object, "description"),
        followers_count: object.get("followers_count").and_then(value_to_u64),
        track_count: object.get("track_count").and_then(value_to_u64),
        playlist_count: object.get("playlist_count").and_then(value_to_u64),
        city: opt_string(object, "city"),
        country_code: opt_string(object, "country_code"),
        verified: object.get("verified").and_then(Value::as_bool),
    })
}

pub fn parse_playlist(value: &Value) -> Result<SoundCloudPlaylist, SoundCloudError> {
    let object = value.as_object().ok_or(SoundCloudError::UnexpectedResponse)?;
    let id = object
        .get("id")
        .and_then(value_to_id)
        .or_else(|| object.get("urn").and_then(value_to_id))
        .ok_or(SoundCloudError::UnexpectedResponse)?;
    let title = opt_string(object, "title").ok_or(SoundCloudError::UnexpectedResponse)?;
    let urn = opt_string(object, "urn").unwrap_or_else(|| format!("soundcloud:playlists:{id}"));
    let owner_name = nested_string(value, &["user", "username"]);
    let owner_id = nested_u64(value, &["user", "id"]).map(|id| id.to_string());
    let is_album = object
        .get("is_album")
        .and_then(Value::as_bool)
        .unwrap_or(false)
        || object
            .get("set_type")
            .and_then(Value::as_str)
            .map(|kind| kind.eq_ignore_ascii_case("album"))
            .unwrap_or(false)
        || object
            .get("playlist_type")
            .and_then(Value::as_str)
            .map(|kind| kind.eq_ignore_ascii_case("album"))
            .unwrap_or(false);
    let mut tracks = Vec::new();
    if let Some(items) = object.get("tracks").and_then(Value::as_array) {
        for item in items {
            let Ok(track) = parse_track(item) else {
                continue;
            };
            tracks.push(SoundCloudPlaylistTrack {
                position: tracks.len() as u32,
                track,
            });
        }
    }
    Ok(SoundCloudPlaylist {
        id,
        urn,
        title,
        description: opt_string(object, "description"),
        owner_name,
        owner_id,
        is_album,
        track_count: object.get("track_count").and_then(value_to_u64),
        duration_ms: object.get("duration").and_then(value_to_u64),
        genre: opt_string(object, "genre"),
        release_date: opt_string(object, "release_date"),
        artwork_url: opt_string(object, "artwork_url"),
        permalink_url: opt_string(object, "permalink_url"),
        tracks,
    })
}

/// Parses a SoundCloud search response (array or `{ collection, next_href }`)
/// into normalized items with offset-based pagination.
pub fn parse_search_page(
    kind: SoundCloudSearchKind,
    value: &Value,
    query: &str,
    offset: u32,
    limit: u32,
    backend: SoundCloudBackendKind,
) -> Result<SoundCloudSearchPage, SoundCloudError> {
    let mut next_href_present = false;
    let mut total = None;
    let collection: &[Value] = if let Some(array) = value.as_array() {
        array
    } else {
        let object = value.as_object().ok_or(SoundCloudError::UnexpectedResponse)?;
        total = object
            .get("total_results")
            .and_then(value_to_u64)
            .or_else(|| object.get("total").and_then(value_to_u64));
        if let Some(next_href) = object.get("next_href").and_then(Value::as_str) {
            if !next_href.trim().is_empty() {
                validate_api_url(next_href, backend.expected_api_host())
                    .map_err(|_| SoundCloudError::UnexpectedResponse)?;
                next_href_present = true;
            }
        }
        object
            .get("collection")
            .and_then(Value::as_array)
            .ok_or(SoundCloudError::UnexpectedResponse)?
            .as_slice()
    };

    let mut items = Vec::new();
    let mut skipped = 0usize;
    for item in collection {
        let parsed = match kind {
            SoundCloudSearchKind::Tracks => parse_track(item).map(SoundCloudSearchItem::Track),
            SoundCloudSearchKind::Users => parse_user(item).map(SoundCloudSearchItem::User),
            SoundCloudSearchKind::Playlists | SoundCloudSearchKind::Albums => {
                parse_playlist(item).map(SoundCloudSearchItem::Playlist)
            }
        };
        match parsed {
            Ok(item) => items.push(item),
            Err(_) => skipped += 1,
        }
    }

    let item_count = items.len() as u32;
    let has_more = if item_count == 0 {
        false
    } else if next_href_present {
        true
    } else if item_count >= limit {
        total
            .map(|total| u64::from(offset) + u64::from(item_count) < total)
            .unwrap_or(true)
    } else {
        false
    };
    let next_offset = has_more.then(|| offset.saturating_add(item_count));

    Ok(SoundCloudSearchPage {
        kind,
        query: query.to_string(),
        offset,
        limit,
        total,
        next_offset,
        has_more,
        source: backend,
        items,
        skipped,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_track_refs_strictly() {
        assert_eq!(SoundCloudTrackRef::parse("sc:123").unwrap().id, "123");
        assert_eq!(SoundCloudTrackRef::parse("123").unwrap().id, "123");
        assert_eq!(
            SoundCloudTrackRef::parse("soundcloud:tracks:123").unwrap().id,
            "123"
        );
        assert_eq!(SoundCloudTrackRef::parse("sc:123").unwrap().display_path(), "sc:123");
        for bad in ["", "sc:", "abc", "sc:0", "sc:012", "https://soundcloud.com/a/b", "sc:-1"] {
            assert!(SoundCloudTrackRef::parse(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn parses_search_kinds_from_command_arguments() {
        assert_eq!(SoundCloudSearchKind::parse("tracks").unwrap(), SoundCloudSearchKind::Tracks);
        assert_eq!(SoundCloudSearchKind::parse("ARTISTS").unwrap(), SoundCloudSearchKind::Users);
        assert_eq!(
            SoundCloudSearchKind::parse("playlists").unwrap(),
            SoundCloudSearchKind::Playlists
        );
        assert_eq!(SoundCloudSearchKind::parse("albums").unwrap(), SoundCloudSearchKind::Albums);
        assert!(SoundCloudSearchKind::parse("unknown").is_err());
    }
}
