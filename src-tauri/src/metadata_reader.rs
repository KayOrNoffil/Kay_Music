//! Metadata Reader (P4.1) — reads tags from audio files without decoding
//! the audio stream. Backed by `lofty`, which parses only the tag sections
//! of a file; the audio payload is never loaded.
//!
//! The reader returns RAW tag values (Options) plus an extracted picture.
//! Source priority (tags vs filename vs Unknown) is resolved in TypeScript
//! (src/lyrics/track-metadata.ts) so the K2.8.5 filename parser stays the
//! single fallback implementation and no artist is ever invented here.

use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};

use lofty::file::{AudioFile, TaggedFileExt};
use lofty::picture::{Picture, PictureType};
use lofty::prelude::*;
use lofty::probe::Probe;
use lofty::tag::{ItemKey, Tag};
use serde::{Deserialize, Serialize};
use std::borrow::Cow;

/// Raw tags of one file. Every field is optional: missing tags are NOT an
/// error — the resolver falls back to the filename.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileTags {
    pub title: Option<String>,
    pub artist: Option<String>,
    pub album: Option<String>,
    pub album_artist: Option<String>,
    pub track_number: Option<u32>,
    pub disc_number: Option<u32>,
    pub year: Option<u32>,
    pub genre: Option<String>,
    /// Duration in milliseconds, when the container provides it.
    pub duration_ms: Option<u64>,
}

fn clean_text(value: Option<Cow<'_, str>>) -> Option<String> {
    let value = value?;
    let trimmed = value.trim();
    if trimmed.is_empty() || trimmed.eq_ignore_ascii_case("unknown") {
        return None;
    }
    Some(trimmed.to_string())
}

fn number_or_none(value: Option<u32>) -> Option<u32> {
    value.filter(|number| *number > 0)
}

fn year_or_none(tag: &Tag) -> Option<u32> {
    // Formats differ: ID3v2.4 stores TDRC (Timestamp), Vorbis stores a DATE
    // string. Try both, validate the range so junk never becomes a year.
    if let Some(text) = tag.get_string(ItemKey::Year) {
        let trimmed = text.trim();
        if let Some(year) = trimmed
            .get(..4)
            .and_then(|prefix| prefix.parse::<u32>().ok())
            && (1000..=9999).contains(&year)
        {
            return Some(year);
        }
    }
    let date = tag.date()?;
    let year = u32::from(date.year);
    if (1000..=9999).contains(&year) {
        Some(year)
    } else {
        None
    }
}

/// Extracted picture bytes with a normalized file extension.
pub type ExtractedPicture = (Vec<u8>, String);

/// Extract the front cover (or the first usable picture) as raw bytes.
/// Oversized and unreadable pictures are skipped defensively.
pub fn extract_front_cover(pictures: &[Picture], max_bytes: usize) -> Option<(Vec<u8>, String)> {
    let mut fallback: Option<&Picture> = None;
    for picture in pictures {
        if picture.data().is_empty() || picture.data().len() > max_bytes {
            continue;
        }
        if picture.pic_type() == PictureType::CoverFront {
            return picture_to_file(picture);
        }
        if fallback.is_none() {
            fallback = Some(picture);
        }
    }
    fallback.and_then(picture_to_file)
}

fn picture_to_file(picture: &Picture) -> Option<(Vec<u8>, String)> {
    let data = picture.data();
    let extension: String = match picture.mime_type() {
        Some(mime) => match mime {
            lofty::picture::MimeType::Jpeg => "jpg".to_string(),
            lofty::picture::MimeType::Png => "png".to_string(),
            lofty::picture::MimeType::Gif => "gif".to_string(),
            lofty::picture::MimeType::Bmp => "bmp".to_string(),
            // Unknown/absent MIME: sniff the magic bytes.
            _ => sniff_image_type(data)?.to_string(),
        },
        None => sniff_image_type(data)?.to_string(),
    };
    Some((data.to_vec(), extension))
}

fn sniff_image_type(data: &[u8]) -> Option<&'static str> {
    if data.starts_with(&[0xFF, 0xD8, 0xFF]) {
        Some("jpg")
    } else if data.starts_with(&[0x89, b'P', b'N', b'G']) {
        Some("png")
    } else if data.starts_with(b"RIFF") && data.len() > 11 && &data[8..12] == b"WEBP" {
        Some("webp")
    } else if data.starts_with(b"GIF8") {
        Some("gif")
    } else {
        None
    }
}

/// Read tags from one file. Returns `Err` only when the file cannot be opened
/// or the container is unrecognizable — callers treat this as a per-file issue.
pub fn read_file_tags(
    path: &Path,
    picture_max_bytes: usize,
) -> Result<(FileTags, Option<ExtractedPicture>), String> {
    let tagged_file = Probe::open(path)
        .map_err(|error| format!("open failed: {error}"))?
        .guess_file_type()
        .map_err(|error| format!("file type guess failed: {error}"))?
        .read()
        .map_err(|error| format!("tag read failed: {error}"))?;

    let mut tags = FileTags::default();
    let mut picture: Option<(Vec<u8>, String)> = None;

    if let Some(tag) = tagged_file
        .primary_tag()
        .or_else(|| tagged_file.first_tag())
    {
        tags.title = clean_text(tag.title());
        tags.artist = clean_text(tag.artist());
        tags.album = clean_text(tag.album());
        tags.album_artist = clean_text(tag.get_string(ItemKey::AlbumArtist).map(Cow::from));
        tags.track_number = number_or_none(tag.track());
        tags.disc_number = number_or_none(tag.disk());
        tags.year = year_or_none(tag);
        tags.genre = clean_text(tag.genre());
        picture = extract_front_cover(tag.pictures(), picture_max_bytes);
    }

    // Container duration (audio properties), independent of tags.
    let duration = tagged_file.properties().duration();
    if duration.as_secs_f64() > 0.0 {
        tags.duration_ms = Some((duration.as_secs_f64() * 1000.0).round() as u64);
    }

    Ok((tags, picture))
}

/// P4.3: batch metadata pass over scanned files. Per-file errors become
/// issues; the batch never aborts because of one damaged file.
pub fn read_tags_for_files(
    files: &mut [crate::library_scan::DiscoveredFile],
    artwork_cache_dir: &Path,
    picture_max_bytes: usize,
    mut on_progress: impl FnMut(usize),
) -> Vec<crate::library_scan::WalkIssue> {
    let mut issues = Vec::new();
    let mut done = 0usize;
    for file in files.iter_mut() {
        match read_file_tags(Path::new(&file.path), picture_max_bytes) {
            Ok((tags, picture)) => {
                file.tags = Some(tags);
                if let Some((data, extension)) = picture {
                    match store_artwork(artwork_cache_dir, &data, &extension) {
                        Ok(_key) => {
                            // Raw bytes travel to merge_scan, which stores the
                            // deduped cache entry and writes the key.
                            file.artwork = Some((data, extension));
                        }
                        Err(error) => issues.push(crate::library_scan::WalkIssue {
                            path: file.path.clone(),
                            error,
                        }),
                    }
                }
            }
            Err(error) => issues.push(crate::library_scan::WalkIssue {
                path: file.path.clone(),
                error,
            }),
        }
        done += 1;
        on_progress(done);
    }
    issues
}

/// 64-bit FNV-1a over artwork bytes — stable cache key, dedupe by content.
pub fn content_hash_hex(data: &[u8]) -> String {
    let mut hash: u64 = 0xcbf29ce484222325;
    for byte in data {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x100000001b3);
    }
    format!("{hash:016x}")
}

/// Persist artwork bytes into the cache dir; returns the cache key
/// (`<hash>.<ext>`). Existing identical artwork is reused (dedupe).
pub fn store_artwork(cache_dir: &Path, data: &[u8], extension: &str) -> Result<String, String> {
    let key = format!("{}.{}", content_hash_hex(data), extension);
    let target = cache_dir.join(&key);
    if target.exists() {
        return Ok(key); // dedupe by content hash
    }
    fs::create_dir_all(cache_dir).map_err(|error| format!("cache dir: {error}"))?;
    // Atomic-ish write: temp file then rename.
    let temp = cache_dir.join(format!(".{key}.tmp"));
    let write_result = (|| -> std::io::Result<()> {
        let mut file = fs::File::create(&temp)?;
        file.write_all(data)?;
        file.sync_all()?;
        drop(file);
        fs::rename(&temp, &target)?;
        Ok(())
    })();
    if write_result.is_err() {
        let _ = fs::remove_file(&temp);
    }
    write_result.map_err(|error| format!("artwork write: {error}"))?;
    Ok(key)
}

/// Load cached artwork bytes back (tests and manual checks; production serves
/// the files through the Tauri asset protocol).
pub fn load_artwork(cache_dir: &Path, key: &str) -> Option<Vec<u8>> {
    // Defensive: the key must not escape the cache dir.
    if key.contains("..") || key.contains('/') || key.contains('\\') {
        return None;
    }
    let mut file = fs::File::open(cache_dir.join(key)).ok()?;
    let mut data = Vec::new();
    file.read_to_end(&mut data).ok()?;
    Some(data)
}

#[allow(dead_code)]
fn _pathbuf_helper() -> PathBuf {
    PathBuf::new()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ffmpeg_available() -> bool {
        std::process::Command::new("ffmpeg")
            .arg("-version")
            .output()
            .map(|out| out.status.success())
            .unwrap_or(false)
    }

    fn make_fixture(dir: &Path, name: &str, args: &[&str]) -> PathBuf {
        let target = dir.join(name);
        let output = std::process::Command::new("ffmpeg")
            .args(["-f", "lavfi", "-i", "sine=frequency=440:duration=0.3", "-y"])
            .args(args)
            .arg(&target)
            .output()
            .expect("ffmpeg run");
        assert!(
            output.status.success(),
            "ffmpeg failed for {name}: {}",
            String::from_utf8_lossy(&output.stderr)
        );
        target
    }

    fn fixture_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("{name}-{}", std::process::id()));
        fs::remove_dir_all(&dir).ok();
        fs::create_dir_all(&dir).expect("mkdir");
        dir
    }

    fn cover_png() -> PathBuf {
        let path = std::env::temp_dir().join(format!("kay-cover-{}.png", std::process::id()));
        if !path.exists() {
            let output = std::process::Command::new("ffmpeg")
                .args([
                    "-f",
                    "lavfi",
                    "-i",
                    "color=c=purple:s=64x64:d=0.1",
                    "-frames:v",
                    "1",
                    "-y",
                ])
                .arg(&path)
                .output()
                .expect("cover ffmpeg");
            assert!(output.status.success());
        }
        path
    }

    #[test]
    fn reads_mp3_id3v2_tags_and_cover() {
        if !ffmpeg_available() {
            return; // environment without ffmpeg: fixture tests are skipped
        }
        let dir = fixture_dir("kay-meta-mp3");
        let cover = cover_png();
        let file = make_fixture(
            &dir,
            "tagged.mp3",
            &[
                "-metadata",
                "title=Neon Sky",
                "-metadata",
                "artist=KAY",
                "-metadata",
                "album=Violet Static",
                "-metadata",
                "album_artist=KAY",
                "-metadata",
                "date=2024",
                "-metadata",
                "genre=Synthwave",
                "-metadata",
                "track=7",
                "-metadata",
                "disc=2",
            ],
        );
        // Attach the cover via a second pass (ID3v2 APIC).
        let with_cover = dir.join("tagged-cover.mp3");
        let output = std::process::Command::new("ffmpeg")
            .args(["-i"])
            .arg(&file)
            .args(["-i"])
            .arg(&cover)
            .args(["-map", "0:a", "-map", "1:v", "-c:a", "copy", "-c:v", "png"])
            .args(["-metadata:s:v", "title=Album cover", "-id3v2_version", "3"])
            .arg(&with_cover)
            .output()
            .expect("cover attach");
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );

        let (tags, picture) = read_file_tags(&with_cover, 8 * 1024 * 1024).expect("read tags");
        assert_eq!(tags.title.as_deref(), Some("Neon Sky"));
        assert_eq!(tags.artist.as_deref(), Some("KAY"));
        assert_eq!(tags.album.as_deref(), Some("Violet Static"));
        assert_eq!(tags.album_artist.as_deref(), Some("KAY"));
        assert_eq!(tags.year, Some(2024));
        assert_eq!(tags.genre.as_deref(), Some("Synthwave"));
        assert_eq!(tags.track_number, Some(7));
        assert_eq!(tags.disc_number, Some(2));
        assert!(
            tags.duration_ms.unwrap_or(0) > 200,
            "duration from container"
        );
        assert!(picture.is_some(), "embedded cover extracted");

        // Cache round-trip.
        let (data, ext) = picture.expect("picture");
        let cache = dir.join("artwork-cache");
        let key = store_artwork(&cache, &data, &ext).expect("store");
        assert!(key.ends_with(&ext));
        assert_eq!(store_artwork(&cache, &data, &ext).expect("dedupe"), key);
        assert_eq!(load_artwork(&cache, &key).expect("load"), data);
        assert!(
            load_artwork(&cache, "../escape.png").is_none(),
            "path escape blocked"
        );

        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn untagged_file_is_not_an_error() {
        if !ffmpeg_available() {
            return;
        }
        let dir = fixture_dir("kay-meta-untagged");
        let file = make_fixture(&dir, "clean.mp3", &["-map_metadata", "-1"]);
        let (tags, picture) = read_file_tags(&file, 8 * 1024 * 1024).expect("read ok");
        assert!(tags.title.is_none());
        assert!(tags.artist.is_none());
        assert!(picture.is_none());
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn flac_vorbis_tags_are_read() {
        if !ffmpeg_available() {
            return;
        }
        let dir = fixture_dir("kay-meta-flac");
        let file = make_fixture(
            &dir,
            "song.flac",
            &[
                "-metadata",
                "title=Deep Blue",
                "-metadata",
                "artist=Lumen",
                "-metadata",
                "album=Tides",
            ],
        );
        let (tags, _) = read_file_tags(&file, 8 * 1024 * 1024).expect("read ok");
        assert_eq!(tags.title.as_deref(), Some("Deep Blue"));
        assert_eq!(tags.artist.as_deref(), Some("Lumen"));
        assert_eq!(tags.album.as_deref(), Some("Tides"));
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn m4a_and_ogg_tags_are_read() {
        if !ffmpeg_available() {
            return;
        }
        let dir = fixture_dir("kay-meta-misc");
        let m4a = make_fixture(
            &dir,
            "song.m4a",
            &["-metadata", "title=M4A Song", "-metadata", "artist=Proxy"],
        );
        let (tags, _) = read_file_tags(&m4a, 8 * 1024 * 1024).expect("m4a ok");
        assert_eq!(tags.title.as_deref(), Some("M4A Song"));

        let ogg = make_fixture(
            &dir,
            "song.ogg",
            &["-metadata", "title=OGG Song", "-metadata", "artist=Proxy"],
        );
        let (tags, _) = read_file_tags(&ogg, 8 * 1024 * 1024).expect("ogg ok");
        assert_eq!(tags.title.as_deref(), Some("OGG Song"));
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn wav_and_damaged_file_behave() {
        if !ffmpeg_available() {
            return;
        }
        let dir = fixture_dir("kay-meta-wav");
        let wav = make_fixture(&dir, "song.wav", &["-metadata", "title=WAV Song"]);
        let (tags, _) = read_file_tags(&wav, 8 * 1024 * 1024).expect("wav ok");
        assert_eq!(tags.title.as_deref(), Some("WAV Song"));

        // Damaged "audio" file: readable bytes, bogus container.
        let broken = dir.join("broken.mp3");
        fs::write(&broken, b"this is not audio at all").expect("write junk");
        assert!(
            read_file_tags(&broken, 8 * 1024 * 1024).is_err(),
            "bogus container errors"
        );
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn oversize_picture_is_skipped() {
        if !ffmpeg_available() {
            return;
        }
        let cover = fs::read(cover_png()).expect("cover bytes");
        let pictures = vec![
            Picture::from_reader(&mut std::io::Cursor::new(cover.clone()))
                .expect("valid png parses"),
        ];
        assert!(extract_front_cover(&pictures, 8 * 1024 * 1024).is_some());
        // A byte cap smaller than the image skips it defensively.
        assert!(extract_front_cover(&pictures, 10).is_none());
    }

    #[test]
    fn content_hash_is_stable_and_distinct() {
        assert_eq!(content_hash_hex(b"abc"), content_hash_hex(b"abc"));
        assert_ne!(content_hash_hex(b"abc"), content_hash_hex(b"abd"));
    }
}
