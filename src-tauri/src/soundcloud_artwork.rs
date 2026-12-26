//! SoundCloud artwork cache (SC-03).
//!
//! Downloads public artwork into the existing KAY artwork cache directory and
//! remembers only a hash of the normalized URL (no query strings, no tokens,
//! no cookies). Separate from `vk_artwork.rs`: VK cache and index are never
//! touched. Production downloads are allowed only from SoundCloud artwork
//! hosts validated by `soundcloud::http::validate_artwork_url`.

use std::collections::HashMap;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use tokio::sync::{Mutex as AsyncMutex, Semaphore};

use reqwest::Client;
use reqwest::Url;
use serde::{Deserialize, Serialize};

use crate::soundcloud::http::validate_artwork_url;

const INDEX_FILE: &str = "soundcloud_artwork_cache.json";
const INDEX_TEMP: &str = "soundcloud_artwork_cache.json.tmp";
const MAX_ARTWORK_BYTES: usize = 5 * 1024 * 1024;
/// Bound concurrent cover downloads triggered by a search/library list.
const MAX_CONCURRENT_DOWNLOADS: usize = 4;

fn fnv1a64(input: &str) -> u64 {
    let mut hash = 0xcbf2_9ce4_8422_2325_u64;
    for byte in input.as_bytes() {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x100_0000_01b3);
    }
    hash
}

/// Normalized cache identity: scheme/host/path without signed query/fragment.
fn normalized_url_key(url: &Url) -> String {
    let host = url.host_str().unwrap_or("").to_ascii_lowercase();
    let path = url.path();
    format!("https://{host}{path}")
}

fn url_cache_hash(url: &Url) -> String {
    format!("{:016x}", fnv1a64(&normalized_url_key(url)))
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct SoundCloudArtworkIndex {
    #[serde(default)]
    version: u32,
    #[serde(default)]
    entries: HashMap<String, String>,
}

pub struct SoundCloudArtworkState {
    root: PathBuf,
    cache_dir: PathBuf,
    client: Client,
    entries: Mutex<HashMap<String, String>>,
    save_gate: Mutex<()>,
    download_limits: Semaphore,
    inflight: AsyncMutex<HashMap<String, Arc<AsyncMutex<()>>>>,
}

impl SoundCloudArtworkState {
    pub fn new(root: PathBuf, cache_dir: PathBuf) -> Result<Self, String> {
        let client = crate::soundcloud::build_http_client().map_err(|error| error.to_string())?;
        let entries = load_index(&root).entries;
        Ok(Self {
            root,
            cache_dir,
            client,
            entries: Mutex::new(entries),
            save_gate: Mutex::new(()),
            download_limits: Semaphore::new(MAX_CONCURRENT_DOWNLOADS),
            inflight: AsyncMutex::new(HashMap::new()),
        })
    }

    fn cached_key(&self, url_hash: &str) -> Option<String> {
        let mut entries = self
            .entries
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let key = entries.get(url_hash).cloned()?;
        if self.cache_dir.join(&key).is_file() {
            Some(key)
        } else {
            entries.remove(url_hash);
            None
        }
    }

    fn remember(&self, url_hash: String, key: String) {
        let mut entries = self
            .entries
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        entries.insert(url_hash, key);
        let snapshot = SoundCloudArtworkIndex {
            version: 1,
            entries: entries.clone(),
        };
        let _guard = self
            .save_gate
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let _ = save_index(&self.root, &snapshot);
    }

    /// Returns a cached artwork key for a SoundCloud artwork URL, downloading
    /// it once if needed. Invalid/unavailable artwork returns `Ok(None)`.
    pub async fn ensure_url(&self, raw_url: &str) -> Result<Option<String>, String> {
        let Some(url) = validate_artwork_url(raw_url) else {
            return Ok(None);
        };
        let hash = url_cache_hash(&url);
        if let Some(key) = self.cached_key(&hash) {
            return Ok(Some(key));
        }
        let url_gate = {
            let mut inflight = self.inflight.lock().await;
            Arc::clone(
                inflight
                    .entry(hash.clone())
                    .or_insert_with(|| Arc::new(AsyncMutex::new(()))),
            )
        };
        let _url_guard = url_gate.lock().await;
        if let Some(key) = self.cached_key(&hash) {
            drop(_url_guard);
            let mut inflight = self.inflight.lock().await;
            if inflight
                .get(&hash)
                .is_some_and(|entry| Arc::ptr_eq(entry, &url_gate))
            {
                inflight.remove(&hash);
            }
            return Ok(Some(key));
        }
        let result = match self.download_limits.acquire().await {
            Err(_) => Err("artwork download limiter closed".to_string()),
            Ok(_permit) => match fetch_artwork(&self.client, &url).await {
                None => Ok(None),
                Some((bytes, extension)) => {
                    match crate::metadata_reader::store_artwork(&self.cache_dir, &bytes, extension)
                    {
                        Ok(key) => {
                            self.remember(hash.clone(), key.clone());
                            Ok(Some(key))
                        }
                        Err(error) => Err(error.to_string()),
                    }
                }
            },
        };
        {
            let mut inflight = self.inflight.lock().await;
            if inflight
                .get(&hash)
                .is_some_and(|entry| Arc::ptr_eq(entry, &url_gate))
            {
                inflight.remove(&hash);
            }
        }
        result
    }
}

fn load_index(root: &Path) -> SoundCloudArtworkIndex {
    let raw = match fs::read(root.join(INDEX_FILE)) {
        Ok(raw) => raw,
        Err(_) => return SoundCloudArtworkIndex::default(),
    };
    serde_json::from_slice::<SoundCloudArtworkIndex>(&raw).unwrap_or_default()
}

fn save_index(root: &Path, index: &SoundCloudArtworkIndex) -> std::io::Result<()> {
    fs::create_dir_all(root)?;
    let payload = serde_json::to_vec(index)?;
    let temp = root.join(INDEX_TEMP);
    let target = root.join(INDEX_FILE);
    let mut file = fs::File::create(&temp)?;
    file.write_all(&payload)?;
    drop(file);
    // Cache index only: atomic rename is enough, an fsync per downloaded
    // cover stalled the async runtime on slow disks.
    fs::rename(temp, target)
}

fn artwork_extension(content_type: &str) -> Option<&'static str> {
    match content_type
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase()
        .as_str()
    {
        "image/jpeg" | "image/jpg" => Some("jpg"),
        "image/png" => Some("png"),
        "image/webp" => Some("webp"),
        _ => None,
    }
}

async fn fetch_artwork(client: &Client, url: &Url) -> Option<(Vec<u8>, &'static str)> {
    let response = client.get(url.clone()).send().await.ok()?;
    if !response.status().is_success() {
        return None;
    }
    let content_type = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .unwrap_or("");
    let extension = artwork_extension(content_type)?;
    if let Some(length) = response.content_length()
        && length > MAX_ARTWORK_BYTES as u64
    {
        return None;
    }
    let mut response = response;
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.ok()? {
        if bytes.len() + chunk.len() > MAX_ARTWORK_BYTES {
            return None;
        }
        bytes.extend_from_slice(&chunk);
    }
    if bytes.is_empty() {
        return None;
    }
    Some((bytes, extension))
}

#[tauri::command]
pub async fn soundcloud_artwork_ensure(
    app: tauri::AppHandle,
    artwork_url: String,
) -> Result<Option<String>, String> {
    use tauri::Manager;
    let state = app.state::<SoundCloudArtworkState>();
    state.ensure_url(&artwork_url).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_soundcloud_artwork_urls() {
        assert!(validate_artwork_url("https://i1.sndcdn.com/artworks-x-t500x500.jpg").is_some());
        assert!(validate_artwork_url("https://a1.sndcdn.com/avatars-x-large.jpg").is_some());
        for bad in [
            "http://i1.sndcdn.com/artworks-x.jpg",
            "https://evil.example/artworks-x.jpg",
            "https://i1.sndcdn.com.evil.example/artworks-x.jpg",
            "https://i2.sndcdn.com/artworks-x.jpg",
            "not-a-url",
        ] {
            assert!(validate_artwork_url(bad).is_none(), "{bad}");
        }
    }

    #[test]
    fn normalized_key_ignores_query_or_fragment() {
        let a = Url::parse("https://i1.sndcdn.com/artworks-a-t500x500.jpg?x=1").unwrap();
        let b = Url::parse("https://i1.sndcdn.com/artworks-a-t500x500.jpg?x=2#frag").unwrap();
        assert_eq!(url_cache_hash(&a), url_cache_hash(&b));
        let c = Url::parse("https://i1.sndcdn.com/artworks-b-t500x500.jpg").unwrap();
        assert_ne!(url_cache_hash(&a), url_cache_hash(&c));
    }

    #[test]
    fn accepts_only_raster_content_types() {
        assert_eq!(artwork_extension("image/jpeg; charset=binary"), Some("jpg"));
        assert_eq!(artwork_extension("image/png"), Some("png"));
        assert_eq!(artwork_extension("image/webp"), Some("webp"));
        assert_eq!(artwork_extension("image/svg+xml"), None);
        assert_eq!(artwork_extension("text/html"), None);
    }

    #[tokio::test]
    async fn invalid_url_never_downloads() {
        let root = std::env::temp_dir().join(format!(
            "kay-sc-art-test-{}-{}",
            std::process::id(),
            "invalid"
        ));
        let state = SoundCloudArtworkState::new(root.clone(), root.join("artwork")).unwrap();
        assert_eq!(
            state.ensure_url("https://evil.example/a.jpg").await,
            Ok(None)
        );
        assert_eq!(state.ensure_url("not-a-url").await, Ok(None));
        let _ = fs::remove_dir_all(root);
    }
}
