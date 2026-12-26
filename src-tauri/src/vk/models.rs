//! Normalized models returned by the VK provider.
//!
//! Raw VK JSON never leaks into KAY UI/Player Core; mapping helpers here are
//! pure and defensive: optional metadata stays `None` instead of being
//! invented, malformed search items are skipped, and unknown stream formats
//! are reported as safe errors.

use std::fmt;
use std::path::Path;

use reqwest::Url;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::vk::error::VkError;

pub const VK_PROVIDER_ID: &str = "vk";
pub const ALLOWED_STREAM_HOST_SUFFIX: &str = ".vkuseraudio.ru";

/// VK audio genre ids (dev.vk.com/ru/reference/objects/audio-genres).
pub fn vk_genre_name(id: i32) -> Option<&'static str> {
    match id {
        1 => Some("Rock"),
        2 => Some("Pop"),
        3 => Some("Rap & Hip-Hop"),
        4 => Some("Easy Listening"),
        5 => Some("House & Dance"),
        6 => Some("Instrumental"),
        7 => Some("Metal"),
        8 => Some("Dubstep"),
        10 => Some("Drum & Bass"),
        11 => Some("Trance"),
        12 => Some("Chanson"),
        13 => Some("Ethnic"),
        14 => Some("Acoustic & Vocal"),
        15 => Some("Reggae"),
        16 => Some("Classical"),
        17 => Some("Indie Pop"),
        18 => Some("Other"),
        19 => Some("Speech"),
        21 => Some("Alternative"),
        22 => Some("Electropop & Disco"),
        1001 => Some("Jazz & Blues"),
        _ => None,
    }
}

/// Stable reference to a VK audio track: `owner_id:audio_id`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct VkTrackRef {
    pub owner_id: i64,
    pub audio_id: i64,
}

impl VkTrackRef {
    pub fn new(owner_id: i64, audio_id: i64) -> Result<Self, VkError> {
        if owner_id == 0 || audio_id <= 0 {
            return Err(VkError::InvalidTrackRef);
        }
        Ok(Self { owner_id, audio_id })
    }

    pub fn parse(input: &str) -> Result<Self, VkError> {
        let trimmed = input.trim();
        let Some((owner, audio)) = trimmed.split_once(':') else {
            return Err(VkError::InvalidTrackRef);
        };
        if audio.contains(':') {
            return Err(VkError::InvalidTrackRef);
        }
        let owner_id = owner.parse::<i64>().map_err(|_| VkError::InvalidTrackRef)?;
        let audio_id = audio.parse::<i64>().map_err(|_| VkError::InvalidTrackRef)?;
        Self::new(owner_id, audio_id)
    }

    /// VK `audio.getById` accepts `audios=ownerId_audioId`.
    pub fn vk_audios_param(&self) -> String {
        format!("{}_{}", self.owner_id, self.audio_id)
    }
}

impl fmt::Display for VkTrackRef {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}:{}", self.owner_id, self.audio_id)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct VkArtist {
    pub id: Option<String>,
    pub name: String,
    #[serde(default)]
    pub domain: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct VkAlbum {
    pub id: Option<i64>,
    pub owner_id: Option<i64>,
    pub title: String,
    pub artwork_url: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct VkTrack {
    pub provider_id: String,
    /// Canonical track id: `owner_id:audio_id`.
    pub id: String,
    pub track_ref: VkTrackRef,
    pub title: String,
    pub artist: Option<String>,
    pub artists: Vec<VkArtist>,
    pub album: Option<VkAlbum>,
    pub duration_sec: Option<u32>,
    pub artwork_url: Option<String>,
    pub has_lyrics: Option<bool>,
    pub explicit: Option<bool>,
    /// VK file fingerprint (shared by an original audio and its copied
    /// My-Music entry); optional metadata, never an identity or URL.
    #[serde(default)]
    pub file_id: Option<String>,
    #[serde(default)]
    pub genre_id: Option<i32>,
    #[serde(default)]
    pub genre: Option<String>,
    #[serde(default)]
    pub release_audio_id: Option<String>,
    /// True when the raw response carried a non-empty stream URL.
    pub can_resolve_stream: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct VkSearchPage {
    pub total: Option<u64>,
    pub offset: u32,
    pub tracks: Vec<VkTrack>,
}

/// One page of the user's personal VK audio library (`audio.get`).
///
/// `skipped` counts malformed/deleted entries that could not be normalized;
/// a bad entry never aborts the whole page.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VkLibraryPage {
    pub total: Option<u64>,
    pub offset: u32,
    pub tracks: Vec<VkTrack>,
    pub skipped: usize,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum StreamFormat {
    Mp3,
}

impl StreamFormat {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Mp3 => "mp3",
        }
    }
}

/// Normalized result of `resolve_stream`.
///
/// `uri` is intentionally redacted in `Debug` so accidental logging cannot
/// leak signed playback URLs. Use the `uri` field only inside the playback
/// adapter (not in logs/UI).
#[derive(Clone, PartialEq, Eq)]
pub struct ResolvedStream {
    pub provider_id: String,
    pub track_id: String,
    pub uri: String,
    pub format: StreamFormat,
    pub content_type: Option<String>,
    pub track: VkTrack,
}

impl fmt::Debug for ResolvedStream {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("ResolvedStream")
            .field("provider_id", &self.provider_id)
            .field("track_id", &self.track_id)
            .field("uri", &"[redacted]")
            .field("format", &self.format)
            .field("content_type", &self.content_type)
            .field("track", &self.track)
            .finish()
    }
}

/// Result of a stream probe (HTTP status, headers and first bytes only;
/// never the URL itself).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StreamProbe {
    pub status: u16,
    pub content_type: Option<String>,
    pub content_length: Option<u64>,
    pub content_range: Option<String>,
    pub accept_ranges: Option<String>,
    pub first_bytes: Vec<u8>,
}

/// Validates that a stream URL is HTTPS and belongs to the VK audio CDN.
///
/// Rejects credentials in URL, non-443 ports and look-alike hosts such as
/// `vkuseraudio.ru.evil.example`.
pub fn validate_stream_url(raw: &str) -> Result<Url, VkError> {
    let url = Url::parse(raw).map_err(|_| VkError::InvalidStreamUrl)?;
    if url.scheme() != "https" {
        return Err(VkError::InvalidStreamUrl);
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err(VkError::InvalidStreamUrl);
    }
    if url.port_or_known_default() != Some(443) {
        return Err(VkError::InvalidStreamUrl);
    }
    let host = url
        .host_str()
        .ok_or(VkError::InvalidStreamUrl)?
        .to_ascii_lowercase();
    let allowed = host == "vkuseraudio.ru" || host.ends_with(ALLOWED_STREAM_HOST_SUFFIX);
    if !allowed {
        return Err(VkError::InvalidStreamUrl);
    }
    Ok(url)
}

fn string_field(value: &Value, key: &str) -> Option<String> {
    value
        .get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|text| !text.is_empty())
        .map(str::to_string)
}

fn boolish_field(value: &Value, key: &str) -> Option<bool> {
    match value.get(key) {
        Some(Value::Bool(flag)) => Some(*flag),
        Some(Value::Number(number)) => number.as_i64().map(|n| n != 0),
        _ => None,
    }
}

fn int_field(value: &Value, key: &str) -> Option<i64> {
    value.get(key).and_then(Value::as_i64)
}

fn u64_field(value: &Value, key: &str) -> Option<u64> {
    value.get(key).and_then(Value::as_u64)
}

fn extract_artwork_url(thumb: Option<&Value>) -> Option<String> {
    let object = thumb?.as_object()?;
    for key in [
        "photo_1200",
        "photo_600",
        "photo_300",
        "photo_270",
        "photo_135",
        "photo_68",
        "photo_34",
    ] {
        if let Some(url) = object
            .get(key)
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|value| !value.is_empty())
        {
            return Some(url.to_string());
        }
    }
    None
}

fn parse_album(value: Option<&Value>) -> Option<VkAlbum> {
    let album = value?.as_object()?;
    let title = album
        .get("title")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|text| !text.is_empty())?
        .to_string();
    let album_value = Value::Object(album.clone());
    Some(VkAlbum {
        id: int_field(&album_value, "id"),
        owner_id: int_field(&album_value, "owner_id"),
        title,
        artwork_url: extract_artwork_url(album.get("thumb")),
    })
}

fn parse_artist_array(value: &Value, key: &str, artists: &mut Vec<VkArtist>) {
    let Some(array) = value.get(key).and_then(Value::as_array) else {
        return;
    };
    for item in array {
        let Some(name) = item
            .get("name")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|text| !text.is_empty())
        else {
            continue;
        };
        let id = match item.get("id") {
            Some(Value::String(id)) if !id.trim().is_empty() => Some(id.clone()),
            Some(Value::Number(id)) => Some(id.to_string()),
            _ => None,
        };
        let duplicate = artists.iter().any(|existing| {
            (id.is_some() && existing.id == id) || existing.name.eq_ignore_ascii_case(name)
        });
        if duplicate {
            continue;
        }
        artists.push(VkArtist {
            id,
            name: name.to_string(),
            domain: string_field(item, "domain"),
        });
    }
}

fn parse_artists(value: &Value, artist: Option<&String>) -> Vec<VkArtist> {
    let mut artists = Vec::new();
    parse_artist_array(value, "main_artists", &mut artists);
    parse_artist_array(value, "featured_artists", &mut artists);
    if artists.is_empty() {
        if let Some(artist) = artist {
            artists.push(VkArtist {
                id: None,
                name: artist.clone(),
                domain: None,
            });
        }
    }
    artists
}

/// Converts a raw VK `Audio` JSON object into `VkTrack`.
///
/// Required fields: `id`, `owner_id`, `title`. Optional metadata is preserved
/// as `None` when absent; no placeholder values are invented.
pub fn parse_audio_item(value: &Value) -> Result<VkTrack, VkError> {
    let object = value.as_object().ok_or(VkError::UnexpectedResponse)?;
    let audio_id = int_field(value, "id").ok_or(VkError::UnexpectedResponse)?;
    let owner_id = int_field(value, "owner_id").ok_or(VkError::UnexpectedResponse)?;
    let track_ref = VkTrackRef::new(owner_id, audio_id).map_err(|_| VkError::UnexpectedResponse)?;
    let title = object
        .get("title")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|text| !text.is_empty())
        .ok_or(VkError::UnexpectedResponse)?
        .to_string();
    let artist = string_field(value, "artist");
    let artists = parse_artists(value, artist.as_ref());
    let album = parse_album(value.get("album"));
    let artwork_url = extract_artwork_url(value.get("thumb"))
        .or_else(|| album.as_ref().and_then(|album| album.artwork_url.clone()));
    let duration_sec = u64_field(value, "duration").map(|seconds| {
        if seconds > u32::MAX as u64 {
            u32::MAX
        } else {
            seconds as u32
        }
    });
    let has_lyrics = boolish_field(value, "has_lyrics");
    let explicit = boolish_field(value, "is_explicit");
    let genre_id = int_field(value, "genre_id").map(|id| id as i32);
    let genre = genre_id.and_then(vk_genre_name).map(str::to_string);
    let can_resolve_stream = value
        .get("url")
        .and_then(Value::as_str)
        .map(|url| !url.trim().is_empty())
        .unwrap_or(false);

    Ok(VkTrack {
        provider_id: VK_PROVIDER_ID.to_string(),
        id: track_ref.to_string(),
        track_ref,
        title,
        artist,
        artists,
        album,
        duration_sec,
        artwork_url,
        has_lyrics,
        explicit,
        file_id: string_field(value, "file_id"),
        genre_id,
        genre,
        release_audio_id: string_field(value, "release_audio_id"),
        can_resolve_stream,
    })
}

/// Parses an `audio.get` response payload (`{ count, items }`) for the
/// personal VK library. Malformed/unavailable entries are skipped and counted
/// rather than failing the whole page.
pub fn parse_audio_page(response: &Value, offset: u32) -> Result<VkLibraryPage, VkError> {
    if response.is_null() {
        return Ok(VkLibraryPage {
            total: Some(0),
            offset,
            tracks: Vec::new(),
            skipped: 0,
        });
    }
    let total = response.get("count").and_then(Value::as_u64);
    let Some(items) = response.get("items").and_then(Value::as_array) else {
        if total == Some(0) {
            return Ok(VkLibraryPage {
                total,
                offset,
                tracks: Vec::new(),
                skipped: 0,
            });
        }
        return Err(VkError::UnexpectedResponse);
    };
    let mut tracks = Vec::with_capacity(items.len());
    let mut skipped = 0usize;
    for item in items {
        match parse_audio_item(item) {
            Ok(track) => tracks.push(track),
            Err(_) => skipped += 1,
        }
    }
    Ok(VkLibraryPage {
        total,
        offset,
        tracks,
        skipped,
    })
}

/// Parses an `audio.search` response payload (`{ count, items }`).
///
/// Missing `items` is accepted only for an explicitly empty result
/// (`count == 0`). Malformed items are skipped rather than crashing.
pub fn parse_search_page(response: &Value, offset: u32) -> Result<VkSearchPage, VkError> {
    if response.is_null() {
        return Ok(VkSearchPage {
            total: Some(0),
            offset,
            tracks: Vec::new(),
        });
    }
    let total = response.get("count").and_then(Value::as_u64);
    let Some(items) = response.get("items").and_then(Value::as_array) else {
        if total == Some(0) {
            return Ok(VkSearchPage {
                total,
                offset,
                tracks: Vec::new(),
            });
        }
        return Err(VkError::UnexpectedResponse);
    };
    let tracks = items
        .iter()
        .filter_map(|item| parse_audio_item(item).ok())
        .collect();
    Ok(VkSearchPage {
        total,
        offset,
        tracks,
    })
}

/// Normalized playlist metadata from `audio.getPlaylists` / `audio.getPlaylistById`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct VkPlaylistInfo {
    pub owner_id: i64,
    pub playlist_id: i64,
    pub title: String,
    pub description: Option<String>,
    pub kind: String,
    pub cover_url: Option<String>,
    pub year: Option<u32>,
    pub genres: Vec<String>,
    pub track_count: u64,
    pub followers: u64,
    pub plays: u64,
    pub created_at_sec: Option<u64>,
    pub updated_at_sec: Option<u64>,
    pub is_following: bool,
    pub can_edit: bool,
    pub can_delete: bool,
    pub original_owner_id: Option<i64>,
    pub original_playlist_id: Option<i64>,
    pub artists: Vec<VkArtist>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VkPlaylistPage {
    pub total: Option<u64>,
    pub offset: u32,
    pub playlists: Vec<VkPlaylistInfo>,
    pub skipped: usize,
}

fn parse_playlist_original(value: &Value, key: &str) -> Option<(i64, i64)> {
    let object = value.get(key)?.as_object()?;
    let owner_id = object.get("owner_id").and_then(Value::as_i64)?;
    let playlist_id = object.get("playlist_id").and_then(Value::as_i64)?;
    Some((owner_id, playlist_id))
}

pub fn parse_playlist_item(value: &Value) -> Result<VkPlaylistInfo, VkError> {
    let object = value.as_object().ok_or(VkError::UnexpectedResponse)?;
    let playlist_id = object
        .get("id")
        .and_then(Value::as_i64)
        .ok_or(VkError::UnexpectedResponse)?;
    let owner_id = object
        .get("owner_id")
        .and_then(Value::as_i64)
        .ok_or(VkError::UnexpectedResponse)?;
    if playlist_id <= 0 || owner_id == 0 {
        return Err(VkError::UnexpectedResponse);
    }
    let title = object
        .get("title")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|text| !text.is_empty())
        .ok_or(VkError::UnexpectedResponse)?
        .to_string();
    let description = object
        .get("description")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|text| !text.is_empty())
        .map(str::to_string);
    let kind = object
        .get("type")
        .and_then(Value::as_str)
        .unwrap_or("ugc")
        .to_string();
    let cover_url = extract_artwork_url(object.get("photo"))
        .or_else(|| extract_artwork_url(object.get("thumbs")));
    let genres = object
        .get("genres")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(|genre| {
                    genre
                        .get("name")
                        .or_else(|| genre.get("title"))
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|name| !name.is_empty())
                        .map(str::to_string)
                })
                .collect()
        })
        .unwrap_or_default();
    let permissions = object.get("permissions");
    let can_edit = permissions
        .and_then(|value| value.get("edit"))
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let can_delete = permissions
        .and_then(|value| value.get("delete"))
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let original = parse_playlist_original(value, "original");
    let year = u64_field(value, "year")
        .filter(|year| *year > 0 && *year <= u32::MAX as u64)
        .map(|year| year as u32);
    let artists = parse_artists(value, None);
    Ok(VkPlaylistInfo {
        owner_id,
        playlist_id,
        title,
        description,
        kind,
        cover_url,
        year,
        genres,
        track_count: u64_field(value, "count").unwrap_or(0),
        followers: u64_field(value, "followers").unwrap_or(0),
        plays: u64_field(value, "plays").unwrap_or(0),
        created_at_sec: u64_field(value, "create_time"),
        updated_at_sec: u64_field(value, "update_time"),
        is_following: boolish_field(value, "is_following").unwrap_or(false),
        can_edit,
        can_delete,
        original_owner_id: original.map(|(owner, _)| owner),
        original_playlist_id: original.map(|(_, playlist)| playlist),
        artists,
    })
}

pub fn parse_playlist_page(response: &Value, offset: u32) -> Result<VkPlaylistPage, VkError> {
    if response.is_null() {
        return Ok(VkPlaylistPage {
            total: Some(0),
            offset,
            playlists: Vec::new(),
            skipped: 0,
        });
    }
    let total = response.get("count").and_then(Value::as_u64);
    let Some(items) = response.get("items").and_then(Value::as_array) else {
        if total == Some(0) {
            return Ok(VkPlaylistPage {
                total,
                offset,
                playlists: Vec::new(),
                skipped: 0,
            });
        }
        return Err(VkError::UnexpectedResponse);
    };
    let mut playlists = Vec::with_capacity(items.len());
    let mut skipped = 0usize;
    for item in items {
        match parse_playlist_item(item) {
            Ok(playlist) => playlists.push(playlist),
            Err(_) => skipped += 1,
        }
    }
    Ok(VkPlaylistPage {
        total,
        offset,
        playlists,
        skipped,
    })
}

fn sanitize_format_label(raw: &str) -> String {
    let label: String = raw
        .trim()
        .split(';')
        .next()
        .unwrap_or("")
        .to_ascii_lowercase()
        .chars()
        .filter(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '/' | '-' | '_' | '+' | '.'))
        .take(32)
        .collect();
    if label.is_empty() {
        "unknown".to_string()
    } else {
        label
    }
}

fn looks_like_mp3_magic(bytes: &[u8]) -> bool {
    bytes.starts_with(b"ID3") || (bytes.len() >= 2 && bytes[0] == 0xFF && (bytes[1] & 0xE0) == 0xE0)
}

/// Classifies a probed stream.
///
/// Direct MP3 is supported; HLS/AAC/unknown responses return a safe
/// `UnsupportedStreamFormat` error instead of panicking or guessing.
pub fn classify_stream(path: &str, probe: &StreamProbe) -> Result<StreamFormat, VkError> {
    let path_lower = path.to_ascii_lowercase();
    let ext = Path::new(&path_lower)
        .extension()
        .and_then(|value| value.to_str())
        .map(str::to_string);
    let content_type = probe
        .content_type
        .as_deref()
        .map(|value| {
            value
                .trim()
                .split(';')
                .next()
                .unwrap_or("")
                .to_ascii_lowercase()
        })
        .unwrap_or_default();

    if path_lower.contains(".m3u8") || content_type.contains("mpegurl") {
        return Err(VkError::UnsupportedStreamFormat {
            format: "hls".to_string(),
        });
    }
    if matches!(ext.as_deref(), Some("m4a") | Some("aac") | Some("mp4"))
        || content_type.starts_with("audio/aac")
        || content_type.starts_with("audio/mp4")
    {
        return Err(VkError::UnsupportedStreamFormat {
            format: "aac".to_string(),
        });
    }
    let ct_is_mp3 = content_type == "audio/mpeg" || content_type == "audio/mp3";
    let ct_is_generic = content_type.is_empty()
        || content_type == "application/octet-stream"
        || content_type == "binary/octet-stream";
    let magic_mp3 = looks_like_mp3_magic(&probe.first_bytes);
    if ct_is_mp3 || magic_mp3 || (ext.as_deref() == Some("mp3") && ct_is_generic) {
        return Ok(StreamFormat::Mp3);
    }
    let label = if !content_type.is_empty() {
        sanitize_format_label(&content_type)
    } else if let Some(ext) = ext {
        sanitize_format_label(&ext)
    } else {
        "unknown".to_string()
    };
    Err(VkError::UnsupportedStreamFormat { format: label })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn probe(content_type: Option<&str>, first_bytes: &[u8]) -> StreamProbe {
        StreamProbe {
            status: 206,
            content_type: content_type.map(str::to_string),
            content_length: Some(2048),
            content_range: Some("bytes 0-2047/7505501".to_string()),
            accept_ranges: Some("bytes".to_string()),
            first_bytes: first_bytes.to_vec(),
        }
    }

    #[test]
    fn track_ref_parses_valid_and_rejects_invalid() {
        assert_eq!(VkTrackRef::parse("123:456").unwrap().to_string(), "123:456");
        assert_eq!(VkTrackRef::parse("-42:7").unwrap().to_string(), "-42:7");
        for bad in [
            "", "abc", "1", "1:2:3", "1:", ":2", "1:0", "0:5", "1:-5", "1:abc",
        ] {
            assert_eq!(
                VkTrackRef::parse(bad),
                Err(VkError::InvalidTrackRef),
                "{bad}"
            );
        }
    }

    #[test]
    fn validates_stream_urls() {
        for good in [
            "https://psv4.vkuseraudio.ru/abc/def/file.mp3?siren=1",
            "https://cs9-5v4.vkuseraudio.ru/x.mp3",
            "https://vkuseraudio.ru/file.mp3",
        ] {
            assert!(validate_stream_url(good).is_ok(), "{good}");
        }
        for bad in [
            "http://psv4.vkuseraudio.ru/file.mp3",
            "https://evil.example.com/file.mp3",
            "https://vkuseraudio.ru.evil.example/file.mp3",
            "https://psv4.vkuseraudio.ru:8443/file.mp3",
            "https://user:pass@psv4.vkuseraudio.ru/file.mp3",
            "not-a-url",
        ] {
            assert_eq!(
                validate_stream_url(bad),
                Err(VkError::InvalidStreamUrl),
                "{bad}"
            );
        }
    }

    #[test]
    fn classifies_mp3_and_rejects_hls_safely() {
        let mp3 = probe(Some("audio/mpeg"), b"ID3\x04\x00");
        assert_eq!(
            classify_stream("/a/b/file.mp3", &mp3),
            Ok(StreamFormat::Mp3)
        );
        let hls = probe(Some("application/vnd.apple.mpegurl"), b"#EXTM3U");
        assert_eq!(
            classify_stream("/a/index.m3u8", &hls),
            Err(VkError::UnsupportedStreamFormat {
                format: "hls".to_string()
            })
        );
        let html = probe(Some("text/html"), b"<html>");
        assert!(matches!(
            classify_stream("/a/file.mp3", &html),
            Err(VkError::UnsupportedStreamFormat { .. })
        ));
    }

    #[test]
    fn missing_optional_metadata_is_not_invented() {
        let item = json!({
            "id": 10,
            "owner_id": 20,
            "title": "Track",
            "duration": 100
        });
        let track = parse_audio_item(&item).unwrap();
        assert_eq!(track.provider_id, "vk");
        assert_eq!(track.id, "20:10");
        assert_eq!(track.title, "Track");
        assert_eq!(track.artist, None);
        assert!(track.artists.is_empty());
        assert_eq!(track.album, None);
        assert_eq!(track.artwork_url, None);
        assert_eq!(track.has_lyrics, None);
        assert_eq!(track.explicit, None);
        assert!(!track.can_resolve_stream);
    }

    #[test]
    fn maps_full_audio_item() {
        let item = json!({
            "id": 456,
            "owner_id": 123,
            "title": "Radioactive",
            "artist": "Imagine Dragons",
            "duration": 188,
            "url": "https://psv4.vkuseraudio.ru/a/b/c.mp3?siren=1",
            "has_lyrics": true,
            "is_explicit": false,
            "main_artists": [{"id": "999", "name": "Imagine Dragons"}],
            "album": {
                "id": 77,
                "owner_id": 5,
                "title": "Night Visions",
                "thumb": {"photo_300": "https://img.example/300.jpg", "photo_600": "https://img.example/600.jpg"}
            },
            "thumb": {"photo_300": "https://img.example/t300.jpg", "photo_600": "https://img.example/t600.jpg"}
        });
        let track = parse_audio_item(&item).unwrap();
        assert_eq!(track.id, "123:456");
        assert_eq!(track.artist.as_deref(), Some("Imagine Dragons"));
        assert_eq!(track.artists[0].id.as_deref(), Some("999"));
        assert_eq!(track.album.as_ref().unwrap().title, "Night Visions");
        assert_eq!(
            track.artwork_url.as_deref(),
            Some("https://img.example/t600.jpg")
        );
        assert_eq!(track.duration_sec, Some(188));
        assert_eq!(track.has_lyrics, Some(true));
        assert_eq!(track.explicit, Some(false));
        assert!(track.can_resolve_stream);
    }

    #[test]
    fn empty_search_page_and_malformed_items_are_safe() {
        let empty = json!({"count": 0, "items": []});
        let page = parse_search_page(&empty, 0).unwrap();
        assert_eq!(page.total, Some(0));
        assert!(page.tracks.is_empty());
        let mixed =
            json!({"count": 2, "items": [{"id": 1}, {"id": 3, "owner_id": 4, "title": "Ok"}]});
        let page = parse_search_page(&mixed, 5).unwrap();
        assert_eq!(page.offset, 5);
        assert_eq!(page.tracks.len(), 1);
        assert_eq!(page.tracks[0].id, "4:3");
        assert_eq!(
            parse_search_page(&json!({}), 0),
            Err(VkError::UnexpectedResponse)
        );
    }

    #[test]
    fn resolved_stream_debug_redacts_uri() {
        let item = json!({
            "id": 1, "owner_id": 2, "title": "T", "duration": 5,
            "url": "https://psv4.vkuseraudio.ru/secret-path/file.mp3?siren=1"
        });
        let track = parse_audio_item(&item).unwrap();
        let stream = ResolvedStream {
            provider_id: "vk".to_string(),
            track_id: track.id.clone(),
            uri: "https://psv4.vkuseraudio.ru/secret-path/file.mp3?siren=1".to_string(),
            format: StreamFormat::Mp3,
            content_type: Some("audio/mpeg".to_string()),
            track,
        };
        let debug = format!("{:?}", stream);
        assert!(debug.contains("[redacted]"));
        assert!(!debug.contains("secret-path"));
        assert!(!debug.contains("https://"));
    }
    #[test]
    fn parses_library_page_and_counts_skipped_entries() {
        let response = json!({
            "count": 3,
            "items": [
                {"id": 1, "owner_id": 10, "title": "One", "duration": 5},
                {"id": 2, "title": "Missing owner"},
                {"id": 3, "owner_id": 10, "title": "Three", "duration": 7, "url": ""}
            ]
        });
        let page = parse_audio_page(&response, 100).unwrap();
        assert_eq!(page.total, Some(3));
        assert_eq!(page.offset, 100);
        assert_eq!(page.tracks.len(), 2);
        assert_eq!(page.skipped, 1);
        assert_eq!(page.tracks[0].id, "10:1");
        assert_eq!(page.tracks[1].id, "10:3");
        assert!(!page.tracks[1].can_resolve_stream);
        let empty = parse_audio_page(&json!({"count": 0, "items": []}), 0).unwrap();
        assert!(empty.tracks.is_empty());
        assert_eq!(empty.skipped, 0);
        assert_eq!(
            parse_audio_page(&json!({}), 0),
            Err(VkError::UnexpectedResponse)
        );
    }
}
