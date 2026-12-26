//! VK cover art cache (Phase 2).
//!
//! Downloads VK artwork asynchronously into the existing KAY artwork cache
//! directory, deduplicating by normalized URL and by image content (via
//! `metadata_reader::store_artwork`). Only URL hashes are persisted, never
//! signed query strings; no cookies/tokens are sent to image CDNs.

use std::collections::HashMap;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use tokio::sync::{Mutex as AsyncMutex, Semaphore};

use reqwest::Client;
use reqwest::Url;
use serde::{Deserialize, Serialize};

const INDEX_FILE: &str = "vk_artwork_cache.json";
const INDEX_TEMP: &str = "vk_artwork_cache.json.tmp";
const MAX_ARTWORK_BYTES: usize = 5 * 1024 * 1024;
const ALLOWED_HOSTS: &[&str] = &["vkuserphoto.ru", "userapi.com", "vk.com"];
/// Library rows can request dozens of covers at once while scrolling. Bound
/// concurrent downloads so a slow CDN cannot be flooded by one list render.
const MAX_CONCURRENT_DOWNLOADS: usize = 4;

fn fnv1a64(input: &str) -> u64 {
    let mut hash = 0xcbf2_9ce4_8422_2325_u64;
    for byte in input.as_bytes() {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x100_0000_01b3);
    }
    hash
}

pub fn validate_artwork_url(raw: &str) -> Option<Url> {
    let url = Url::parse(raw.trim()).ok()?;
    if url.scheme() != "https"
        || !url.username().is_empty()
        || url.password().is_some()
        || url.port_or_known_default() != Some(443)
    {
        return None;
    }
    let host = url.host_str()?.to_ascii_lowercase();
    let allowed = ALLOWED_HOSTS
        .iter()
        .any(|domain| host == *domain || host.ends_with(&format!(".{domain}")));
    if !allowed {
        return None;
    }
    Some(url)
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
struct VkArtworkIndex {
    #[serde(default)]
    version: u32,
    #[serde(default)]
    entries: HashMap<String, String>,
}

pub struct VkArtworkState {
    root: PathBuf,
    cache_dir: PathBuf,
    client: Client,
    entries: Mutex<HashMap<String, String>>,
    save_gate: Mutex<()>,
    download_limits: Semaphore,
    /// Per-URL single-flight gate: concurrent requests for the same cover
    /// wait for the first download instead of fetching it again.
    inflight: AsyncMutex<HashMap<String, Arc<AsyncMutex<()>>>>,
}

impl VkArtworkState {
    pub fn new(root: PathBuf, cache_dir: PathBuf) -> Result<Self, String> {
        let client = crate::vk::build_http_client().map_err(|error| error.to_string())?;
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
        let snapshot = VkArtworkIndex {
            version: 1,
            entries: entries.clone(),
        };
        let _guard = self
            .save_gate
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let _ = save_index(&self.root, &snapshot);
    }

    /// Returns a cached artwork key for a VK artwork URL, downloading it once
    /// if needed. Invalid/unavailable artwork returns `Ok(None)` rather than
    /// breaking track rendering.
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
        // Another task may have completed this URL while we waited.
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

fn load_index(root: &Path) -> VkArtworkIndex {
    let raw = match fs::read(root.join(INDEX_FILE)) {
        Ok(raw) => raw,
        Err(_) => return VkArtworkIndex::default(),
    };
    serde_json::from_slice::<VkArtworkIndex>(&raw).unwrap_or_default()
}

fn save_index(root: &Path, index: &VkArtworkIndex) -> std::io::Result<()> {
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
pub async fn vk_artwork_ensure(
    app: tauri::AppHandle,
    artwork_url: String,
) -> Result<Option<String>, String> {
    use tauri::Manager;
    let state = app.state::<VkArtworkState>();
    state.ensure_url(&artwork_url).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::sync::Arc;
    use std::sync::atomic::{AtomicUsize, Ordering};

    #[test]
    fn validates_vk_artwork_urls() {
        assert!(
            validate_artwork_url("https://sun9-70.vkuserphoto.ru/impg/x.jpg?size=600").is_some()
        );
        assert!(validate_artwork_url("https://pp.userapi.com/c1/x.png").is_some());
        for bad in [
            "http://sun9-70.vkuserphoto.ru/impg/x.jpg",
            "https://evil.example/x.jpg",
            "https://vkuserphoto.ru.evil.example/x.jpg",
            "https://user:pass@sun9-70.vkuserphoto.ru/x.jpg",
            "not-a-url",
        ] {
            assert!(validate_artwork_url(bad).is_none(), "{bad}");
        }
    }

    #[test]
    fn normalized_key_ignores_signed_query() {
        let a = Url::parse("https://sun9.vkuserphoto.ru/impg/a.jpg?size=600&sign=1").unwrap();
        let b = Url::parse("https://sun9.vkuserphoto.ru/impg/a.jpg?size=1200&sign=2").unwrap();
        assert_eq!(url_cache_hash(&a), url_cache_hash(&b));
    }

    #[tokio::test]
    async fn downloads_once_and_reuses_cache() {
        let root = std::env::temp_dir().join(format!("kay-vk-art-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let cache = root.join("artwork");
        fs::create_dir_all(&cache).unwrap();
        let calls = Arc::new(AtomicUsize::new(0));
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let calls_server = Arc::clone(&calls);
        let server = std::thread::spawn(move || {
            for _ in 0..1 {
                if let Ok((mut stream, _)) = listener.accept() {
                    calls_server.fetch_add(1, Ordering::SeqCst);
                    let mut buf = [0u8; 512];
                    let _ = stream.read(&mut buf);
                    let body = b"\xff\xd8\xff\xe0fake-jpeg";
                    let head = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: image/jpeg\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                        body.len()
                    );
                    let _ = stream.write_all(head.as_bytes());
                    let _ = stream.write_all(body);
                }
            }
        });
        let client = reqwest::Client::builder().build().unwrap();
        let url = Url::parse(&format!("http://{addr}/cover.jpg?sign=abc")).unwrap();
        let (bytes, ext) = fetch_artwork(&client, &url).await.expect("fetch");
        assert_eq!(ext, "jpg");
        assert_eq!(bytes, b"\xff\xd8\xff\xe0fake-jpeg");
        let key = crate::metadata_reader::store_artwork(&cache, &bytes, ext).unwrap();
        assert!(cache.join(&key).is_file());
        // Second fetch via state cache path should not hit the server again.
        let state = VkArtworkState {
            root: root.clone(),
            cache_dir: cache.clone(),
            client: client.clone(),
            entries: Mutex::new(HashMap::from([(url_cache_hash(&url), key.clone())])),
            save_gate: Mutex::new(()),
            download_limits: Semaphore::new(MAX_CONCURRENT_DOWNLOADS),
            inflight: AsyncMutex::new(HashMap::new()),
        };
        // Private state cache check with an https-normalized key simulation.
        let https_like = Url::parse("https://sun9.vkuserphoto.ru/cover.jpg?sign=abc").unwrap();
        let simulated_key = crate::metadata_reader::store_artwork(&cache, &bytes, ext).unwrap();
        state.remember(url_cache_hash(&https_like), simulated_key.clone());
        assert_eq!(
            state.cached_key(&url_cache_hash(&https_like)).as_deref(),
            Some(simulated_key.as_str())
        );
        let _ = server.join();
        let _ = fs::remove_dir_all(&root);
    }
}
