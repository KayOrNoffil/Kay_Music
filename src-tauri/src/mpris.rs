//! MPRIS 2.2 integration for KAY Music (Linux / KDE Plasma).
//!
//! The MPRIS layer is provider-agnostic: it reads the real Player Core state
//! (`PlaybackService`) for PlaybackStatus/Position and forwards control
//! commands to the existing frontend Player/Queue handlers via a Tauri event
//! (`mpris-command`). Metadata comes from the current track snapshot (local or
//! remote provider) through `mpris_update_metadata`.
//!
//! Secrets, tokens, cookies and provider stream URLs are never published.
//! Remote artwork is downloaded into a managed cache directory and exposed to
//! MPRIS as a local `file://` URL; the cache is cleaned on track change,
//! startup and shutdown.

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::str::FromStr;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use reqwest::header::CONTENT_TYPE;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};
use zbus::connection::Builder;
use zbus::object_server::SignalEmitter;
use zbus::zvariant::{Array, ObjectPath, OwnedValue, Signature, Str, Value};
use zbus::{Connection, interface};

use crate::audio_frame::PlaybackStatus;
use crate::playback_service::PlaybackService;

pub const MPRIS_BUS_NAME: &str = "org.mpris.MediaPlayer2.kaymusic";
pub const MPRIS_OBJECT_PATH: &str = "/org/mpris/MediaPlayer2";
pub const MPRIS_ROOT_IFACE: &str = "org.mpris.MediaPlayer2";
pub const MPRIS_PLAYER_IFACE: &str = "org.mpris.MediaPlayer2.Player";
pub const MPRIS_COMMAND_EVENT: &str = "mpris-command";
pub const MPRIS_IDENTITY: &str = "KAY Music";
pub const MPRIS_DESKTOP_ENTRY: &str = "KAY Music";
const NO_TRACK_PATH: &str = "/org/mpris/MediaPlayer2/TrackList/NoTrack";
const TRACK_PATH_PREFIX: &str = "/com/kaymusic/KAYMusic/track/";
const MAX_ARTWORK_BYTES: usize = 5 * 1024 * 1024;

static ARTWORK_COUNTER: AtomicU64 = AtomicU64::new(0);

/// Host abstraction so MPRIS logic can be tested with a mocked Player Core
/// while production uses Tauri/PlaybackService.
pub trait MprisHost: Send + Sync {
    fn playback_status(&self) -> &'static str;
    fn position_ms(&self) -> i64;
    fn volume(&self) -> Option<f64>;
    fn emit_command(&self, command: serde_json::Value) -> Result<(), String>;
    fn raise(&self) -> Result<(), String>;
    fn quit(&self) -> Result<(), String>;
}

struct TauriMprisHost {
    app: AppHandle,
}

impl MprisHost for TauriMprisHost {
    fn playback_status(&self) -> &'static str {
        let status = self.app.state::<PlaybackService>().status();
        mpris_playback_status(&status)
    }

    fn position_ms(&self) -> i64 {
        self.app
            .state::<PlaybackService>()
            .status()
            .position_ms
            .unwrap_or(0) as i64
    }

    fn volume(&self) -> Option<f64> {
        self.app
            .state::<PlaybackService>()
            .status()
            .volume
            .map(f64::from)
    }

    fn emit_command(&self, command: serde_json::Value) -> Result<(), String> {
        self.app
            .emit(MPRIS_COMMAND_EVENT, command)
            .map_err(|error| error.to_string())
    }

    fn raise(&self) -> Result<(), String> {
        if let Some(window) = self.app.get_webview_window("main") {
            let _ = window.unminimize();
            let _ = window.show();
            let _ = window.set_focus();
        }
        Ok(())
    }

    fn quit(&self) -> Result<(), String> {
        self.app.exit(0);
        Ok(())
    }
}

/// Maps the Player Core `PlaybackStatus` to the MPRIS PlaybackStatus string.
pub fn mpris_playback_status(status: &PlaybackStatus) -> &'static str {
    if status.running {
        return "Playing";
    }
    if status.error.is_some()
        || status.ended
        || status.load_id == 0
        || status.position_ms.unwrap_or(0) == 0
    {
        "Stopped"
    } else {
        "Paused"
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct MprisMetadataUpdate {
    pub track_key: Option<String>,
    pub title: Option<String>,
    pub artist: Option<String>,
    pub artists: Vec<String>,
    pub album: Option<String>,
    pub duration_ms: Option<u64>,
    pub artwork_key: Option<String>,
    pub artwork_url: Option<String>,
    pub can_play: Option<bool>,
    pub can_pause: Option<bool>,
    pub can_seek: Option<bool>,
    pub can_go_next: Option<bool>,
    pub can_go_previous: Option<bool>,
    pub loop_status: Option<String>,
    pub shuffle: Option<bool>,
}

struct MprisInner {
    track_key: Option<String>,
    title: Option<String>,
    artist: Option<String>,
    artists: Vec<String>,
    album: Option<String>,
    duration_ms: Option<u64>,
    artwork_path: Option<PathBuf>,
    remote_artwork_path: Option<PathBuf>,
    artwork_request: Option<String>,
    artwork_generation: u64,
    can_play: bool,
    can_pause: bool,
    can_seek: bool,
    can_go_next: bool,
    can_go_previous: bool,
    loop_status: String,
    shuffle: bool,
}

impl Default for MprisInner {
    fn default() -> Self {
        Self {
            track_key: None,
            title: None,
            artist: None,
            artists: Vec::new(),
            album: None,
            duration_ms: None,
            artwork_path: None,
            remote_artwork_path: None,
            artwork_request: None,
            artwork_generation: 0,
            can_play: false,
            can_pause: false,
            can_seek: false,
            can_go_next: false,
            can_go_previous: false,
            loop_status: "None".to_string(),
            shuffle: false,
        }
    }
}

pub(crate) struct RemoteArtworkJob {
    generation: u64,
    track_key: String,
    url: String,
}

pub struct MprisShared {
    host: Arc<dyn MprisHost>,
    inner: Mutex<MprisInner>,
    local_artwork_dir: PathBuf,
    remote_artwork_dir: PathBuf,
    artwork_client: reqwest::Client,
    connection: Mutex<Option<Connection>>,
    last_playback_status: Mutex<Option<&'static str>>,
}

fn lock_unpoisoned<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn clean_optional(value: Option<&String>) -> Option<String> {
    value
        .map(|text| text.trim())
        .filter(|text| !text.is_empty())
        .map(str::to_string)
}

fn fnv1a64(input: &str) -> u64 {
    let mut hash = 0xcbf2_9ce4_8422_2325_u64;
    for byte in input.as_bytes() {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x100_0000_01b3);
    }
    hash
}

fn track_object_path(track_key: &str) -> String {
    format!("{TRACK_PATH_PREFIX}{:016x}", fnv1a64(track_key))
}

fn owned_string(value: &str) -> OwnedValue {
    OwnedValue::from(Str::from(value.to_string()))
}

fn owned_string_array(values: &[String]) -> Option<OwnedValue> {
    if values.is_empty() {
        return None;
    }
    let signature = Signature::from_str("s").ok()?;
    let mut array = Array::new(&signature);
    for value in values {
        array.append(Value::from(value.as_str())).ok()?;
    }
    OwnedValue::try_from(array).ok()
}

fn path_to_file_url(path: &Path) -> Option<String> {
    reqwest::Url::from_file_path(path)
        .ok()
        .map(|url| url.to_string())
}

pub fn validate_artwork_url(raw: &str) -> Option<String> {
    let url = reqwest::Url::parse(raw.trim()).ok()?;
    if url.scheme() != "https"
        || !url.username().is_empty()
        || url.password().is_some()
        || url.host_str().map(str::is_empty).unwrap_or(true)
    {
        return None;
    }
    Some(url.to_string())
}

fn resolve_local_artwork(local_dir: &Path, key: &str) -> Option<PathBuf> {
    let key = key.trim();
    if key.is_empty()
        || key == "."
        || key == ".."
        || key.contains("..")
        || key.contains('/')
        || key.contains('\\')
    {
        return None;
    }
    let path = local_dir.join(key);
    path.is_file().then_some(path)
}

fn remove_remote_artwork_file(remote_dir: &Path, path: Option<PathBuf>) {
    let Some(path) = path else {
        return;
    };
    if path.starts_with(remote_dir) {
        let _ = fs::remove_file(path);
    }
}

fn cleanup_remote_artwork_dir(remote_dir: &Path) {
    let _ = fs::remove_dir_all(remote_dir);
    let _ = fs::create_dir_all(remote_dir);
}

impl MprisShared {
    pub(crate) fn new(
        host: Arc<dyn MprisHost>,
        local_artwork_dir: PathBuf,
        remote_artwork_dir: PathBuf,
    ) -> Self {
        let initial_status = host.playback_status();
        let artwork_client = reqwest::Client::builder()
            .https_only(true)
            .timeout(Duration::from_secs(8))
            .connect_timeout(Duration::from_secs(4))
            .redirect(reqwest::redirect::Policy::limited(2))
            .user_agent("KAY Music MPRIS artwork")
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());
        Self {
            host,
            inner: Mutex::new(MprisInner::default()),
            local_artwork_dir,
            remote_artwork_dir,
            artwork_client,
            connection: Mutex::new(None),
            last_playback_status: Mutex::new(Some(initial_status)),
        }
    }

    pub(crate) fn set_connection(&self, connection: Connection) {
        *lock_unpoisoned(&self.connection) = Some(connection);
    }

    pub(crate) fn remote_artwork_dir(&self) -> &Path {
        &self.remote_artwork_dir
    }

    pub(crate) fn claim_playback_status(&self, status: &'static str) -> bool {
        let mut last = lock_unpoisoned(&self.last_playback_status);
        if *last == Some(status) {
            return false;
        }
        *last = Some(status);
        true
    }

    pub(crate) fn metadata_dictionary(&self) -> HashMap<String, OwnedValue> {
        let inner = lock_unpoisoned(&self.inner);
        let mut map = HashMap::new();
        let track_path = inner
            .track_key
            .as_deref()
            .map(track_object_path)
            .unwrap_or_else(|| NO_TRACK_PATH.to_string());
        if let Ok(path) = ObjectPath::try_from(track_path.as_str()) {
            map.insert("mpris:trackid".to_string(), OwnedValue::from(path));
        }
        if let Some(title) = clean_optional(inner.title.as_ref()) {
            map.insert("xesam:title".to_string(), owned_string(&title));
        }
        let artists: Vec<String> = if !inner.artists.is_empty() {
            inner
                .artists
                .iter()
                .map(|artist| artist.trim().to_string())
                .filter(|artist| !artist.is_empty())
                .collect()
        } else {
            clean_optional(inner.artist.as_ref())
                .map(|artist| vec![artist])
                .unwrap_or_default()
        };
        if let Some(value) = owned_string_array(&artists) {
            map.insert("xesam:artist".to_string(), value);
        }
        if let Some(album) = clean_optional(inner.album.as_ref()) {
            map.insert("xesam:album".to_string(), owned_string(&album));
        }
        if let Some(duration_ms) = inner.duration_ms.filter(|duration| *duration > 0) {
            map.insert(
                "mpris:length".to_string(),
                OwnedValue::from((duration_ms * 1000).min(i64::MAX as u64) as i64),
            );
        }
        if let Some(path) = inner.artwork_path.as_ref()
            && path.is_file()
            && let Some(art_url) = path_to_file_url(path)
        {
            map.insert("mpris:artUrl".to_string(), owned_string(&art_url));
        }
        map
    }

    fn matches_track_id(&self, track_id: &str) -> bool {
        let inner = lock_unpoisoned(&self.inner);
        inner.track_key.is_some() && self.current_track_id_locked(&inner) == track_id
    }

    fn current_track_id_locked(&self, inner: &MprisInner) -> String {
        inner
            .track_key
            .as_deref()
            .map(track_object_path)
            .unwrap_or_else(|| NO_TRACK_PATH.to_string())
    }

    pub(crate) fn apply_metadata_update(
        &self,
        update: &MprisMetadataUpdate,
    ) -> (Vec<&'static str>, Option<RemoteArtworkJob>) {
        let track_key = clean_optional(update.track_key.as_ref());
        let title = clean_optional(update.title.as_ref());
        let artist = clean_optional(update.artist.as_ref());
        let mut artists: Vec<String> = update
            .artists
            .iter()
            .map(|artist| artist.trim().to_string())
            .filter(|artist| !artist.is_empty())
            .collect();
        if artists.is_empty()
            && let Some(artist) = artist.as_ref()
        {
            artists.push(artist.clone());
        }
        let album = clean_optional(update.album.as_ref());
        let duration_ms = update.duration_ms.filter(|duration| *duration > 0);
        let local_artwork = update
            .artwork_key
            .as_deref()
            .and_then(|key| resolve_local_artwork(&self.local_artwork_dir, key));
        let remote_url = update.artwork_url.as_deref().and_then(validate_artwork_url);
        // Stable hashed request keys: no provider URL is kept in the state.
        let remote_request_key = remote_url.as_ref().map(|url| {
            format!(
                "remote:{:016x}",
                fnv1a64(&format!("{}|{}", track_key.as_deref().unwrap_or(""), url))
            )
        });
        let new_artwork_request = if let Some(path) = local_artwork.as_ref() {
            Some(format!("local:{}", path.display()))
        } else {
            remote_request_key
        };

        let mut old_remote = None;
        let mut changed: Vec<&'static str> = Vec::new();
        let mut job = None;
        {
            let mut inner = lock_unpoisoned(&self.inner);
            let old_snapshot = (
                inner.track_key.clone(),
                inner.title.clone(),
                inner.artist.clone(),
                inner.artists.clone(),
                inner.album.clone(),
                inner.duration_ms,
                inner.artwork_path.clone(),
            );
            let track_changed = inner.track_key != track_key;

            inner.track_key = track_key.clone();
            inner.title = title;
            inner.artist = artist;
            inner.artists = artists;
            inner.album = album;
            inner.duration_ms = duration_ms;

            if track_changed || inner.artwork_request != new_artwork_request {
                old_remote = inner.remote_artwork_path.take();
                inner.artwork_request = new_artwork_request;
                inner.artwork_generation = inner.artwork_generation.wrapping_add(1);
                if let Some(path) = local_artwork {
                    inner.artwork_path = Some(path);
                } else if let Some(url) = remote_url {
                    inner.artwork_path = None;
                    let generation = inner.artwork_generation;
                    let track_key_for_job =
                        track_key.clone().unwrap_or_else(|| "artwork".to_string());
                    job = Some(RemoteArtworkJob {
                        generation,
                        track_key: track_key_for_job,
                        url,
                    });
                } else {
                    inner.artwork_path = None;
                }
            }

            let new_snapshot = (
                inner.track_key.clone(),
                inner.title.clone(),
                inner.artist.clone(),
                inner.artists.clone(),
                inner.album.clone(),
                inner.duration_ms,
                inner.artwork_path.clone(),
            );
            if old_snapshot != new_snapshot {
                changed.push("Metadata");
            }

            let set_bool = |slot: &mut bool,
                            value: Option<bool>,
                            name: &'static str,
                            changed: &mut Vec<&'static str>| {
                if let Some(value) = value
                    && *slot != value
                {
                    *slot = value;
                    changed.push(name);
                }
            };
            set_bool(
                &mut inner.can_play,
                update.can_play,
                "CanPlay",
                &mut changed,
            );
            set_bool(
                &mut inner.can_pause,
                update.can_pause,
                "CanPause",
                &mut changed,
            );
            set_bool(
                &mut inner.can_seek,
                update.can_seek,
                "CanSeek",
                &mut changed,
            );
            set_bool(
                &mut inner.can_go_next,
                update.can_go_next,
                "CanGoNext",
                &mut changed,
            );
            set_bool(
                &mut inner.can_go_previous,
                update.can_go_previous,
                "CanGoPrevious",
                &mut changed,
            );
            if let Some(status) = update.loop_status.as_deref() {
                let normalized = match status {
                    "None" | "Track" | "Playlist" => status,
                    _ => "None",
                };
                if inner.loop_status != normalized {
                    inner.loop_status = normalized.to_string();
                    changed.push("LoopStatus");
                }
            }
            set_bool(&mut inner.shuffle, update.shuffle, "Shuffle", &mut changed);
        }
        remove_remote_artwork_file(&self.remote_artwork_dir, old_remote);
        (changed, job)
    }

    pub(crate) fn apply_downloaded_artwork(
        &self,
        track_key: &str,
        generation: u64,
        path: PathBuf,
    ) -> Option<Vec<&'static str>> {
        let mut old_remote = None;
        let accepted = {
            let mut inner = lock_unpoisoned(&self.inner);
            if inner.artwork_generation != generation
                || inner.track_key.as_deref() != Some(track_key)
            {
                false
            } else {
                old_remote = inner.remote_artwork_path.replace(path.clone());
                inner.artwork_path = Some(path.clone());
                true
            }
        };
        if !accepted {
            remove_remote_artwork_file(&self.remote_artwork_dir, Some(path));
            return None;
        }
        if old_remote.as_ref() != Some(&path) {
            remove_remote_artwork_file(&self.remote_artwork_dir, old_remote);
        }
        Some(vec!["Metadata"])
    }

    fn clear_remote_artwork(&self) {
        let old = lock_unpoisoned(&self.inner).remote_artwork_path.take();
        remove_remote_artwork_file(&self.remote_artwork_dir, old);
    }

    pub(crate) fn cleanup_artwork(&self) {
        self.clear_remote_artwork();
        cleanup_remote_artwork_dir(&self.remote_artwork_dir);
    }

    pub(crate) async fn emit_changed_properties(&self, props: &[&'static str]) {
        if props.is_empty() {
            return;
        }
        let Some(connection) = lock_unpoisoned(&self.connection).clone() else {
            return;
        };
        let Ok(interface) = connection
            .object_server()
            .interface::<_, MprisPlayer>(MPRIS_OBJECT_PATH)
            .await
        else {
            return;
        };
        let player = interface.get().await;
        let emitter = interface.signal_emitter();
        for prop in props {
            let result = match *prop {
                "Metadata" => player.metadata_changed(emitter).await,
                "PlaybackStatus" => player.playback_status_changed(emitter).await,
                "CanPlay" => player.can_play_changed(emitter).await,
                "CanPause" => player.can_pause_changed(emitter).await,
                "CanSeek" => player.can_seek_changed(emitter).await,
                "CanGoNext" => player.can_go_next_changed(emitter).await,
                "CanGoPrevious" => player.can_go_previous_changed(emitter).await,
                "LoopStatus" => player.loop_status_changed(emitter).await,
                "Shuffle" => player.shuffle_changed(emitter).await,
                _ => Ok(()),
            };
            if let Err(error) = result {
                log::debug!("MPRIS PropertiesChanged emit failed: {error}");
                break;
            }
        }
    }

    async fn emit_seeked(&self, position_us: i64) {
        let Some(connection) = lock_unpoisoned(&self.connection).clone() else {
            return;
        };
        let Ok(emitter) = SignalEmitter::new(&connection, MPRIS_OBJECT_PATH) else {
            return;
        };
        let _ = emitter
            .emit(MPRIS_PLAYER_IFACE, "Seeked", &(position_us,))
            .await;
    }

    fn inner_flags(&self) -> (bool, bool, bool, bool, bool) {
        let inner = lock_unpoisoned(&self.inner);
        (
            inner.can_play,
            inner.can_pause,
            inner.can_seek,
            inner.can_go_next,
            inner.can_go_previous,
        )
    }

    fn duration_ms(&self) -> Option<u64> {
        lock_unpoisoned(&self.inner).duration_ms
    }

    fn send_command(&self, action: &str, position_ms: Option<i64>) -> zbus::fdo::Result<()> {
        let mut command = serde_json::Map::new();
        command.insert(
            "action".to_string(),
            serde_json::Value::String(action.to_string()),
        );
        if let Some(position_ms) = position_ms {
            command.insert(
                "positionMs".to_string(),
                serde_json::Value::from(position_ms.max(0)),
            );
        }
        self.host
            .emit_command(serde_json::Value::Object(command))
            .map_err(zbus::fdo::Error::Failed)
    }
}

pub struct MprisState {
    pub(crate) shared: Arc<MprisShared>,
}

struct MprisRoot {
    shared: Arc<MprisShared>,
}

#[interface(name = "org.mpris.MediaPlayer2")]
impl MprisRoot {
    #[zbus(property(emits_changed_signal = "false"))]
    fn identity(&self) -> String {
        MPRIS_IDENTITY.to_string()
    }

    #[zbus(property(emits_changed_signal = "false"))]
    fn desktop_entry(&self) -> String {
        MPRIS_DESKTOP_ENTRY.to_string()
    }

    #[zbus(property(emits_changed_signal = "false"))]
    fn can_quit(&self) -> bool {
        true
    }

    #[zbus(property(emits_changed_signal = "false"))]
    fn can_raise(&self) -> bool {
        true
    }

    #[zbus(property(emits_changed_signal = "false"))]
    fn has_track_list(&self) -> bool {
        false
    }

    #[zbus(property(emits_changed_signal = "false"))]
    fn supported_uri_schemes(&self) -> Vec<String> {
        Vec::new()
    }

    #[zbus(property(emits_changed_signal = "false"))]
    fn supported_mime_types(&self) -> Vec<String> {
        Vec::new()
    }

    async fn raise(&self) -> zbus::fdo::Result<()> {
        self.shared.host.raise().map_err(zbus::fdo::Error::Failed)
    }

    async fn quit(&self) -> zbus::fdo::Result<()> {
        self.shared.host.quit().map_err(zbus::fdo::Error::Failed)
    }
}

struct MprisPlayer {
    shared: Arc<MprisShared>,
}

#[interface(name = "org.mpris.MediaPlayer2.Player")]
impl MprisPlayer {
    #[zbus(property)]
    fn playback_status(&self) -> String {
        self.shared.host.playback_status().to_string()
    }

    #[zbus(property)]
    fn loop_status(&self) -> String {
        lock_unpoisoned(&self.shared.inner).loop_status.clone()
    }

    #[zbus(property)]
    fn shuffle(&self) -> bool {
        lock_unpoisoned(&self.shared.inner).shuffle
    }

    #[zbus(property)]
    fn rate(&self) -> f64 {
        1.0
    }

    #[zbus(property)]
    fn metadata(&self) -> HashMap<String, OwnedValue> {
        self.shared.metadata_dictionary()
    }

    #[zbus(property)]
    fn volume(&self) -> f64 {
        self.shared.host.volume().unwrap_or(1.0)
    }

    #[zbus(property(emits_changed_signal = "false"))]
    fn position(&self) -> i64 {
        self.shared.host.position_ms().saturating_mul(1000)
    }

    #[zbus(property(emits_changed_signal = "false"))]
    fn minimum_rate(&self) -> f64 {
        1.0
    }

    #[zbus(property(emits_changed_signal = "false"))]
    fn maximum_rate(&self) -> f64 {
        1.0
    }

    #[zbus(property)]
    fn can_go_next(&self) -> bool {
        self.shared.inner_flags().3
    }

    #[zbus(property)]
    fn can_go_previous(&self) -> bool {
        self.shared.inner_flags().4
    }

    #[zbus(property)]
    fn can_play(&self) -> bool {
        self.shared.inner_flags().0
    }

    #[zbus(property)]
    fn can_pause(&self) -> bool {
        self.shared.inner_flags().1
    }

    #[zbus(property)]
    fn can_seek(&self) -> bool {
        self.shared.inner_flags().2
    }

    #[zbus(property(emits_changed_signal = "false"))]
    fn can_control(&self) -> bool {
        true
    }

    async fn next(&self) -> zbus::fdo::Result<()> {
        self.shared.send_command("next", None)
    }

    async fn previous(&self) -> zbus::fdo::Result<()> {
        self.shared.send_command("previous", None)
    }

    async fn pause(&self) -> zbus::fdo::Result<()> {
        self.shared.send_command("pause", None)
    }

    async fn play_pause(&self) -> zbus::fdo::Result<()> {
        self.shared.send_command("play_pause", None)
    }

    async fn stop(&self) -> zbus::fdo::Result<()> {
        self.shared.send_command("stop", None)
    }

    async fn play(&self) -> zbus::fdo::Result<()> {
        self.shared.send_command("play", None)
    }

    async fn seek(&self, offset: i64) -> zbus::fdo::Result<()> {
        if !self.shared.inner_flags().2 {
            return Err(zbus::fdo::Error::Failed(
                "Seeking is not supported for the current track".to_string(),
            ));
        }
        let current_ms = self.shared.host.position_ms();
        let mut target_ms = current_ms.saturating_add(offset / 1000);
        if let Some(duration_ms) = self.shared.duration_ms() {
            let duration = duration_ms.min(i64::MAX as u64) as i64;
            if duration > 0 {
                target_ms = target_ms.clamp(0, duration);
            }
        } else {
            target_ms = target_ms.max(0);
        }
        self.shared.send_command("seek", Some(target_ms))?;
        self.shared
            .emit_seeked(target_ms.saturating_mul(1000))
            .await;
        Ok(())
    }

    async fn set_position(&self, track_id: ObjectPath<'_>, position: i64) -> zbus::fdo::Result<()> {
        if !self.shared.inner_flags().2 {
            return Err(zbus::fdo::Error::Failed(
                "Seeking is not supported for the current track".to_string(),
            ));
        }
        if position < 0 {
            return Err(zbus::fdo::Error::InvalidArgs(
                "Position must not be negative".to_string(),
            ));
        }
        if !self.shared.matches_track_id(track_id.as_str()) {
            return Err(zbus::fdo::Error::InvalidArgs(
                "Track id does not match the current track".to_string(),
            ));
        }
        let mut target_ms = position / 1000;
        if let Some(duration_ms) = self.shared.duration_ms() {
            let duration = duration_ms.min(i64::MAX as u64) as i64;
            if duration > 0 {
                target_ms = target_ms.clamp(0, duration);
            }
        }
        self.shared.send_command("seek", Some(target_ms))?;
        self.shared
            .emit_seeked(target_ms.saturating_mul(1000))
            .await;
        Ok(())
    }

    async fn open_uri(&self, _uri: &str) -> zbus::fdo::Result<()> {
        Err(zbus::fdo::Error::Failed(
            "OpenUri is not supported".to_string(),
        ))
    }

    #[zbus(signal)]
    async fn seeked(emitter: &SignalEmitter<'_>, position: i64) -> zbus::Result<()>;
}

pub(crate) async fn serve_mpris(
    shared: Arc<MprisShared>,
    bus_name: &str,
) -> zbus::Result<Connection> {
    let connection = Builder::session()?
        .name(bus_name.to_string())?
        .build()
        .await?;
    connection
        .object_server()
        .at(
            MPRIS_OBJECT_PATH,
            MprisRoot {
                shared: Arc::clone(&shared),
            },
        )
        .await?;
    connection
        .object_server()
        .at(
            MPRIS_OBJECT_PATH,
            MprisPlayer {
                shared: Arc::clone(&shared),
            },
        )
        .await?;
    shared.set_connection(connection.clone());
    Ok(connection)
}

pub fn start(app: AppHandle) {
    if app.try_state::<MprisState>().is_some() {
        return;
    }
    let local_artwork_dir = app
        .path()
        .app_data_dir()
        .map(|dir| dir.join("artwork"))
        .unwrap_or_else(|_| PathBuf::from("/tmp/kay-artwork"));
    let remote_artwork_dir = app
        .path()
        .app_data_dir()
        .map(|dir| dir.join("mpris-artwork"))
        .unwrap_or_else(|_| std::env::temp_dir().join("kay-mpris-artwork"));
    cleanup_remote_artwork_dir(&remote_artwork_dir);
    let host = Arc::new(TauriMprisHost { app: app.clone() });
    let shared = Arc::new(MprisShared::new(
        host,
        local_artwork_dir,
        remote_artwork_dir,
    ));
    app.manage(MprisState {
        shared: Arc::clone(&shared),
    });
    tauri::async_runtime::spawn(async move {
        match serve_mpris(Arc::clone(&shared), MPRIS_BUS_NAME).await {
            Ok(_connection) => {
                log::info!("MPRIS service started as {MPRIS_BUS_NAME}");
            }
            Err(error) => {
                log::warn!("MPRIS unavailable: {error}");
            }
        }
    });
}

pub fn notify_playback_status(app: &AppHandle, status: &PlaybackStatus) {
    let Some(state) = app.try_state::<MprisState>() else {
        return;
    };
    let new_status = mpris_playback_status(status);
    if !state.shared.claim_playback_status(new_status) {
        return;
    }
    let shared = Arc::clone(&state.shared);
    tauri::async_runtime::spawn(async move {
        shared.emit_changed_properties(&["PlaybackStatus"]).await;
    });
}

pub fn shutdown(app: &AppHandle) {
    let Some(state) = app.try_state::<MprisState>() else {
        return;
    };
    let shared = Arc::clone(&state.shared);
    shared.cleanup_artwork();
    let connection = lock_unpoisoned(&shared.connection).take();
    if let Some(connection) = connection {
        let _ = tauri::async_runtime::spawn(async move {
            let _ = connection.close().await;
        });
    }
}

async fn download_artwork_parsed(
    client: &reqwest::Client,
    url: reqwest::Url,
    dest_dir: &Path,
    name: &str,
) -> Result<PathBuf, String> {
    fs::create_dir_all(dest_dir).map_err(|_| "artwork directory unavailable".to_string())?;
    let response = client
        .get(url)
        .send()
        .await
        .map_err(|_| "artwork request failed".to_string())?;
    if !response.status().is_success() {
        return Err("artwork request returned an error".to_string());
    }
    let content_type = response
        .headers()
        .get(CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .map(|value| {
            value
                .split(';')
                .next()
                .unwrap_or("")
                .trim()
                .to_ascii_lowercase()
        })
        .unwrap_or_default();
    let extension = match content_type.as_str() {
        "image/jpeg" | "image/jpg" => "jpg",
        "image/png" => "png",
        "image/webp" => "webp",
        _ => return Err("unsupported artwork content type".to_string()),
    };
    if let Some(length) = response.content_length()
        && length > MAX_ARTWORK_BYTES as u64
    {
        return Err("artwork too large".to_string());
    }
    let mut response = response;
    let mut bytes = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| "artwork download failed".to_string())?
    {
        if bytes.len() + chunk.len() > MAX_ARTWORK_BYTES {
            return Err("artwork too large".to_string());
        }
        bytes.extend_from_slice(&chunk);
    }
    if bytes.is_empty() {
        return Err("empty artwork".to_string());
    }
    let counter = ARTWORK_COUNTER.fetch_add(1, Ordering::SeqCst);
    let final_path = dest_dir.join(format!("{name}.{extension}"));
    let temp_path = dest_dir.join(format!(".tmp-{name}-{}-{counter}.part", std::process::id()));
    fs::write(&temp_path, &bytes).map_err(|_| "artwork write failed".to_string())?;
    if fs::rename(&temp_path, &final_path).is_err() {
        let _ = fs::remove_file(&temp_path);
        return Err("artwork write failed".to_string());
    }
    Ok(final_path)
}

pub(crate) async fn download_artwork_url(
    client: &reqwest::Client,
    url: &str,
    dest_dir: &Path,
    name: &str,
) -> Result<PathBuf, String> {
    let parsed = validate_artwork_url(url).ok_or_else(|| "invalid artwork URL".to_string())?;
    let parsed = reqwest::Url::parse(&parsed).map_err(|_| "invalid artwork URL".to_string())?;
    download_artwork_parsed(client, parsed, dest_dir, name).await
}

pub fn artwork_cache_name(track_key: &str, url: &str) -> String {
    format!("remote-{:016x}", fnv1a64(&format!("{track_key}|{url}")))
}

#[tauri::command]
pub async fn mpris_update_metadata(
    app: AppHandle,
    update: MprisMetadataUpdate,
) -> Result<(), String> {
    let Some(state) = app.try_state::<MprisState>() else {
        return Ok(());
    };
    let shared = Arc::clone(&state.shared);
    let (changed, job) = shared.apply_metadata_update(&update);
    shared.emit_changed_properties(&changed).await;
    if let Some(job) = job {
        let shared_for_task = Arc::clone(&shared);
        let client = shared.artwork_client.clone();
        let name = artwork_cache_name(&job.track_key, &job.url);
        tauri::async_runtime::spawn(async move {
            if let Ok(path) = download_artwork_url(
                &client,
                &job.url,
                shared_for_task.remote_artwork_dir(),
                &name,
            )
            .await
            {
                if let Some(changed) =
                    shared_for_task.apply_downloaded_artwork(&job.track_key, job.generation, path)
                {
                    shared_for_task.emit_changed_properties(&changed).await;
                }
            }
        });
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use futures_util::StreamExt;
    use std::sync::atomic::AtomicBool;
    use std::sync::atomic::AtomicI64;
    use std::sync::atomic::AtomicU64 as TestAtomicU64;
    use zbus::zvariant::OwnedObjectPath;

    static TEST_COUNTER: TestAtomicU64 = TestAtomicU64::new(0);

    struct MockHost {
        status: Mutex<&'static str>,
        position_ms: AtomicI64,
        volume: Mutex<Option<f64>>,
        commands: Mutex<Vec<serde_json::Value>>,
        raised: AtomicBool,
        quit: AtomicBool,
    }

    impl MockHost {
        fn new(status: &'static str) -> Arc<Self> {
            Arc::new(Self {
                status: Mutex::new(status),
                position_ms: AtomicI64::new(0),
                volume: Mutex::new(Some(0.75)),
                commands: Mutex::new(Vec::new()),
                raised: AtomicBool::new(false),
                quit: AtomicBool::new(false),
            })
        }

        fn set_status(&self, status: &'static str) {
            *lock_unpoisoned(&self.status) = status;
        }

        fn commands(&self) -> Vec<serde_json::Value> {
            self.commands.lock().unwrap().clone()
        }
    }

    impl MprisHost for MockHost {
        fn playback_status(&self) -> &'static str {
            *lock_unpoisoned(&self.status)
        }

        fn position_ms(&self) -> i64 {
            self.position_ms.load(Ordering::SeqCst)
        }

        fn volume(&self) -> Option<f64> {
            *lock_unpoisoned(&self.volume)
        }

        fn emit_command(&self, command: serde_json::Value) -> Result<(), String> {
            self.commands.lock().unwrap().push(command);
            Ok(())
        }

        fn raise(&self) -> Result<(), String> {
            self.raised.store(true, Ordering::SeqCst);
            Ok(())
        }

        fn quit(&self) -> Result<(), String> {
            self.quit.store(true, Ordering::SeqCst);
            Ok(())
        }
    }

    struct TempArtworkDirs {
        local: PathBuf,
        remote: PathBuf,
    }

    impl TempArtworkDirs {
        fn new() -> Self {
            let id = TEST_COUNTER.fetch_add(1, Ordering::SeqCst);
            let base =
                std::env::temp_dir().join(format!("kay-mpris-test-{}-{id}", std::process::id()));
            let local = base.join("artwork");
            let remote = base.join("mpris-artwork");
            let _ = fs::create_dir_all(&local);
            let _ = fs::create_dir_all(&remote);
            Self { local, remote }
        }
    }

    impl Drop for TempArtworkDirs {
        fn drop(&mut self) {
            if let Some(base) = self.local.parent() {
                let _ = fs::remove_dir_all(base);
            }
        }
    }

    fn status(
        running: bool,
        load_id: u64,
        position_ms: Option<u64>,
        ended: bool,
        error: Option<&str>,
    ) -> PlaybackStatus {
        PlaybackStatus {
            running,
            source: crate::audio_frame::AudioFrameSource::Live,
            target_fps: 30,
            emitted_frames: 0,
            error: error.map(str::to_string),
            position_ms,
            duration_ms: Some(100_000),
            volume: Some(1.0),
            ended,
            playback_sequence: 1,
            load_id,
            track_path: Some("vk:1:2".to_string()),
        }
    }

    fn full_update(track_key: &str, title: &str) -> MprisMetadataUpdate {
        MprisMetadataUpdate {
            track_key: Some(track_key.to_string()),
            title: Some(title.to_string()),
            artist: Some("Imagine Dragons".to_string()),
            artists: vec!["Imagine Dragons".to_string()],
            album: Some("Night Visions".to_string()),
            duration_ms: Some(188_000),
            artwork_key: None,
            artwork_url: None,
            can_play: Some(true),
            can_pause: Some(true),
            can_seek: Some(true),
            can_go_next: Some(true),
            can_go_previous: Some(true),
            loop_status: Some("Playlist".to_string()),
            shuffle: Some(true),
        }
    }

    fn owned_str(metadata: &HashMap<String, OwnedValue>, key: &str) -> String {
        String::try_from(metadata.get(key).unwrap().try_clone().unwrap()).unwrap()
    }

    fn owned_strings(metadata: &HashMap<String, OwnedValue>, key: &str) -> Vec<String> {
        Vec::<String>::try_from(metadata.get(key).unwrap().try_clone().unwrap()).unwrap()
    }

    #[test]
    fn maps_playback_status_from_player_core() {
        assert_eq!(
            mpris_playback_status(&status(true, 1, Some(1000), false, None)),
            "Playing"
        );
        assert_eq!(
            mpris_playback_status(&status(false, 1, Some(5000), false, None)),
            "Paused"
        );
        assert_eq!(
            mpris_playback_status(&status(false, 1, Some(0), false, None)),
            "Stopped"
        );
        assert_eq!(
            mpris_playback_status(&status(false, 1, Some(100_000), true, None)),
            "Stopped"
        );
        assert_eq!(
            mpris_playback_status(&status(false, 1, Some(1000), false, Some("err"))),
            "Stopped"
        );
        assert_eq!(
            mpris_playback_status(&status(false, 0, None, false, None)),
            "Stopped"
        );
    }

    #[test]
    fn metadata_mapping_and_missing_artwork() {
        let dirs = TempArtworkDirs::new();
        let host = MockHost::new("Stopped");
        let shared = MprisShared::new(host.clone(), dirs.local.clone(), dirs.remote.clone());

        let update = full_update("local:/music/a.flac", "Radioactive");
        let (changed, job) = shared.apply_metadata_update(&update);
        assert!(changed.contains(&"Metadata"));
        assert!(changed.contains(&"CanPlay"));
        assert!(changed.contains(&"CanSeek"));
        assert!(changed.contains(&"CanGoNext"));
        assert!(changed.contains(&"CanGoPrevious"));
        assert!(changed.contains(&"LoopStatus"));
        assert!(changed.contains(&"Shuffle"));
        assert!(job.is_none());

        let metadata = shared.metadata_dictionary();
        assert_eq!(owned_str(&metadata, "xesam:title"), "Radioactive");
        assert_eq!(owned_str(&metadata, "xesam:album"), "Night Visions");
        assert_eq!(
            i64::try_from(metadata.get("mpris:length").unwrap()).unwrap(),
            188_000_000
        );
        let artists = owned_strings(&metadata, "xesam:artist");
        assert_eq!(artists, vec!["Imagine Dragons".to_string()]);
        let track_path =
            OwnedObjectPath::try_from(metadata.get("mpris:trackid").unwrap().try_clone().unwrap())
                .unwrap();
        assert_eq!(
            track_path.as_str(),
            track_object_path("local:/music/a.flac")
        );
        assert!(
            !metadata.contains_key("mpris:artUrl"),
            "missing artwork must not publish a fake artUrl"
        );

        // Local artwork produces a local file:// URL and never a provider URL.
        fs::write(dirs.local.join("cover.jpg"), b"jpeg").unwrap();
        let mut with_art = full_update("local:/music/a.flac", "Radioactive");
        with_art.artwork_key = Some("cover.jpg".to_string());
        let (changed, job) = shared.apply_metadata_update(&with_art);
        assert!(changed.contains(&"Metadata"));
        assert!(job.is_none());
        let metadata = shared.metadata_dictionary();
        let art_url = owned_str(&metadata, "mpris:artUrl");
        assert!(art_url.starts_with("file://"));
        assert!(art_url.contains("cover.jpg"));
        assert!(!art_url.contains("vkuseraudio"));

        // Track change without artwork clears the previous cover.
        let mut no_art = full_update("local:/music/b.flac", "Believer");
        no_art.artwork_key = None;
        shared.apply_metadata_update(&no_art);
        let metadata = shared.metadata_dictionary();
        assert!(!metadata.contains_key("mpris:artUrl"));
        assert_eq!(owned_str(&metadata, "xesam:title"), "Believer");
    }

    #[test]
    fn validates_and_cleans_local_artwork_keys() {
        let dirs = TempArtworkDirs::new();
        fs::write(dirs.local.join("cover.png"), b"png").unwrap();
        assert!(resolve_local_artwork(&dirs.local, "cover.png").is_some());
        assert!(resolve_local_artwork(&dirs.local, "../cover.png").is_none());
        assert!(resolve_local_artwork(&dirs.local, "dir/cover.png").is_none());
        assert!(resolve_local_artwork(&dirs.local, "..").is_none());
        assert!(resolve_local_artwork(&dirs.local, "missing.png").is_none());
    }

    #[test]
    fn artwork_url_validation_rejects_unsafe_schemes() {
        assert_eq!(
            validate_artwork_url("https://sun9.example.com/photo.jpg"),
            Some("https://sun9.example.com/photo.jpg".to_string())
        );
        assert!(validate_artwork_url("http://sun9.example.com/photo.jpg").is_none());
        assert!(validate_artwork_url("file:///etc/passwd").is_none());
        assert!(validate_artwork_url("https://user:pass@sun9.example.com/a.jpg").is_none());
        assert!(validate_artwork_url("not a url").is_none());
    }

    #[test]
    fn missing_capabilities_default_to_false() {
        let dirs = TempArtworkDirs::new();
        let host = MockHost::new("Stopped");
        let shared = MprisShared::new(host, dirs.local.clone(), dirs.remote.clone());
        let flags = shared.inner_flags();
        assert_eq!(flags, (false, false, false, false, false));
        assert_eq!(shared.duration_ms(), None);
        let metadata = shared.metadata_dictionary();
        assert_eq!(
            OwnedObjectPath::try_from(metadata.get("mpris:trackid").unwrap().try_clone().unwrap())
                .unwrap()
                .as_str(),
            NO_TRACK_PATH
        );
    }

    #[tokio::test]
    async fn remote_artwork_download_is_cached_and_cleaned_up() {
        use std::io::{Read, Write};
        use std::net::TcpListener;

        let dirs = TempArtworkDirs::new();
        let body = b"\xff\xd8\xff\xe0fake-jpeg-data";
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let server = std::thread::spawn(move || {
            if let Ok((mut stream, _)) = listener.accept() {
                let mut buf = [0u8; 512];
                let _ = stream.read(&mut buf);
                let response = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: image/jpeg\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    body.len()
                );
                let _ = stream.write_all(response.as_bytes());
                let _ = stream.write_all(body);
            }
        });
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(3))
            .build()
            .unwrap();
        let url = reqwest::Url::parse(&format!("http://{addr}/cover.jpg")).unwrap();
        let path = download_artwork_parsed(&client, url, &dirs.remote, "remote-test")
            .await
            .expect("download artwork");
        server.join().ok();
        assert!(path.is_file());
        assert_eq!(fs::read(&path).unwrap(), body);
        let entries: Vec<_> = fs::read_dir(&dirs.remote)
            .unwrap()
            .filter_map(|entry| entry.ok())
            .collect();
        assert_eq!(entries.len(), 1, "no temp files may leak");
        assert!(
            entries[0]
                .file_name()
                .to_string_lossy()
                .starts_with("remote-test.")
        );

        cleanup_remote_artwork_dir(&dirs.remote);
        assert_eq!(fs::read_dir(&dirs.remote).unwrap().count(), 0);
    }

    #[tokio::test]
    async fn apply_downloaded_artwork_is_generation_guarded() {
        let dirs = TempArtworkDirs::new();
        let host = MockHost::new("Playing");
        let shared = MprisShared::new(host, dirs.local.clone(), dirs.remote.clone());
        // Simulate a remote request scheduling state without network.
        let mut update = full_update("vk:1:2", "Remote");
        update.artwork_url = Some("https://sun9.example.com/cover.jpg".to_string());
        let (_changed, job) = shared.apply_metadata_update(&update);
        assert!(job.is_some());
        let job = job.unwrap();
        // Provider URL must never appear in metadata before/without download.
        let metadata = shared.metadata_dictionary();
        assert!(!metadata.contains_key("mpris:artUrl"));

        let downloaded = dirs.remote.join("remote-hash.jpg");
        fs::write(&downloaded, b"image").unwrap();
        assert!(
            shared
                .apply_downloaded_artwork(&job.track_key, job.generation, downloaded.clone())
                .is_some()
        );
        let metadata = shared.metadata_dictionary();
        let art_url = owned_str(&metadata, "mpris:artUrl");
        assert!(art_url.starts_with("file://"));
        assert!(!art_url.contains("sun9.example.com"));
        assert!(downloaded.is_file());

        // A stale generation is ignored and its file removed.
        let stale = dirs.remote.join("stale.jpg");
        fs::write(&stale, b"stale").unwrap();
        assert!(
            shared
                .apply_downloaded_artwork(&job.track_key, job.generation + 1, stale.clone())
                .is_none()
        );
        assert!(!stale.exists());
        shared.cleanup_artwork();
        assert!(!downloaded.exists());
    }

    async fn wait_bus_name_ready(client: &Connection, bus_name: &str) {
        let deadline = tokio::time::Instant::now() + Duration::from_secs(3);
        loop {
            let proxy = zbus::Proxy::new(client, bus_name, MPRIS_OBJECT_PATH, MPRIS_ROOT_IFACE)
                .await
                .unwrap();
            if proxy.get_property::<String>("Identity").await.is_ok() {
                return;
            }
            if tokio::time::Instant::now() >= deadline {
                panic!("MPRIS bus name did not become ready");
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn mpris_dbus_contract_roundtrip() {
        let Ok(client) = zbus::Connection::session().await else {
            eprintln!("skipping real D-Bus MPRIS test: session bus unavailable");
            return;
        };
        let dirs = TempArtworkDirs::new();
        let host = MockHost::new("Playing");
        host.position_ms.store(10_000, Ordering::SeqCst);
        let shared = Arc::new(MprisShared::new(
            host.clone(),
            dirs.local.clone(),
            dirs.remote.clone(),
        ));
        fs::write(dirs.local.join("cover.jpg"), b"jpeg").unwrap();
        let mut update = full_update("vk:474499160:456632213", "Radioactive");
        update.artwork_key = Some("cover.jpg".to_string());
        shared.apply_metadata_update(&update);

        let id = TEST_COUNTER.fetch_add(1, Ordering::SeqCst);
        let bus_name = format!(
            "org.mpris.MediaPlayer2.kaytest{}_{}",
            std::process::id(),
            id
        );
        let server_connection = serve_mpris(Arc::clone(&shared), &bus_name)
            .await
            .expect("serve MPRIS on test bus");
        wait_bus_name_ready(&client, &bus_name).await;

        let root = zbus::Proxy::new(
            &client,
            bus_name.as_str(),
            MPRIS_OBJECT_PATH,
            MPRIS_ROOT_IFACE,
        )
        .await
        .unwrap();
        assert_eq!(
            root.get_property::<String>("Identity").await.unwrap(),
            "KAY Music"
        );
        assert_eq!(
            root.get_property::<String>("DesktopEntry").await.unwrap(),
            "KAY Music"
        );
        assert!(root.get_property::<bool>("CanRaise").await.unwrap());
        assert!(root.get_property::<bool>("CanQuit").await.unwrap());
        assert!(!root.get_property::<bool>("HasTrackList").await.unwrap());
        root.call_method("Raise", &()).await.unwrap();
        assert!(host.raised.load(Ordering::SeqCst));

        let player = zbus::proxy::Builder::<zbus::Proxy<'_>>::new(&client)
            .destination(bus_name.as_str())
            .unwrap()
            .path(MPRIS_OBJECT_PATH)
            .unwrap()
            .interface(MPRIS_PLAYER_IFACE)
            .unwrap()
            .cache_properties(zbus::proxy::CacheProperties::No)
            .build()
            .await
            .unwrap();
        assert_eq!(
            player
                .get_property::<String>("PlaybackStatus")
                .await
                .unwrap(),
            "Playing"
        );
        assert_eq!(
            player.get_property::<i64>("Position").await.unwrap(),
            10_000_000
        );
        assert!(player.get_property::<bool>("CanSeek").await.unwrap());
        assert!(player.get_property::<bool>("CanGoNext").await.unwrap());
        assert!(player.get_property::<bool>("CanGoPrevious").await.unwrap());
        assert!(player.get_property::<bool>("CanPause").await.unwrap());
        assert!(player.get_property::<bool>("CanPlay").await.unwrap());
        assert!(player.get_property::<bool>("CanControl").await.unwrap());
        assert_eq!(
            player.get_property::<String>("LoopStatus").await.unwrap(),
            "Playlist"
        );
        assert!(player.get_property::<bool>("Shuffle").await.unwrap());
        assert_eq!(player.get_property::<f64>("Volume").await.unwrap(), 0.75);

        let metadata: HashMap<String, OwnedValue> = player.get_property("Metadata").await.unwrap();
        assert_eq!(owned_str(&metadata, "xesam:title"), "Radioactive");
        let artist_values = owned_strings(&metadata, "xesam:artist");
        assert_eq!(artist_values, vec!["Imagine Dragons".to_string()]);
        assert_eq!(owned_str(&metadata, "xesam:album"), "Night Visions");
        let art_url = owned_str(&metadata, "mpris:artUrl");
        assert!(art_url.starts_with("file://"));
        let track_id =
            OwnedObjectPath::try_from(metadata.get("mpris:trackid").unwrap().try_clone().unwrap())
                .unwrap();
        assert_eq!(
            track_id.as_str(),
            track_object_path("vk:474499160:456632213")
        );

        // Control methods are forwarded to the existing Player/Queue layer.
        for method in ["PlayPause", "Next", "Previous", "Pause", "Stop", "Play"] {
            player.call_method(method, &()).await.unwrap();
        }
        let commands = host.commands();
        let actions: Vec<&str> = commands
            .iter()
            .filter_map(|command| command.get("action").and_then(|v| v.as_str()))
            .collect();
        assert_eq!(
            actions,
            vec!["play_pause", "next", "previous", "pause", "stop", "play"]
        );

        // Seek (relative) and SetPosition use PlaybackService position/duration.
        let before = host.commands().len();
        player
            .call_method("Seek", &(-2_000_000_i64,))
            .await
            .unwrap();
        let commands = host.commands();
        assert_eq!(commands.len(), before + 1);
        assert_eq!(commands.last().unwrap()["action"], "seek");
        assert_eq!(commands.last().unwrap()["positionMs"], 8_000);

        player
            .call_method("SetPosition", &(track_id.clone(), 5_000_000_i64))
            .await
            .unwrap();
        let commands = host.commands();
        assert_eq!(commands.last().unwrap()["action"], "seek");
        assert_eq!(commands.last().unwrap()["positionMs"], 5_000);

        let wrong_track =
            ObjectPath::try_from("/com/kaymusic/KAYMusic/track/0000000000000000").unwrap();
        let error = player
            .call_method("SetPosition", &(wrong_track, 1_000_000_i64))
            .await;
        assert!(error.is_err(), "wrong track id must be rejected");

        // Real PropertiesChanged delivery on metadata update.
        let props = zbus::fdo::PropertiesProxy::builder(&client)
            .destination(bus_name.as_str())
            .unwrap()
            .path(MPRIS_OBJECT_PATH)
            .unwrap()
            .build()
            .await
            .unwrap();
        let mut stream = props.receive_properties_changed().await.unwrap();
        let mut next = update.clone();
        next.title = Some("Believer".to_string());
        let (changed, _job) = shared.apply_metadata_update(&next);
        shared.emit_changed_properties(&changed).await;
        let signal = tokio::time::timeout(Duration::from_secs(2), stream.next())
            .await
            .expect("PropertiesChanged timeout")
            .expect("PropertiesChanged signal");
        let args = signal.args().expect("PropertiesChanged args");
        assert!(
            args.changed_properties.contains_key("Metadata"),
            "PropertiesChanged must include Metadata: {:?}",
            args.changed_properties.keys().collect::<Vec<_>>()
        );
        assert_eq!(
            player
                .get_property::<String>("PlaybackStatus")
                .await
                .unwrap(),
            "Playing"
        );
        // Status transition updates the property and emits changed signal.
        host.set_status("Paused");
        shared.claim_playback_status("Paused");
        shared.emit_changed_properties(&["PlaybackStatus"]).await;
        assert_eq!(
            player
                .get_property::<String>("PlaybackStatus")
                .await
                .unwrap(),
            "Paused"
        );

        // Closing the connection releases the bus name and the MPRIS object.
        server_connection.close().await.unwrap();
        shared.cleanup_artwork();
        tokio::time::sleep(Duration::from_millis(100)).await;
        let after_close = zbus::Proxy::new(
            &client,
            bus_name.as_str(),
            MPRIS_OBJECT_PATH,
            MPRIS_ROOT_IFACE,
        )
        .await
        .unwrap();
        assert!(
            after_close
                .get_property::<String>("Identity")
                .await
                .is_err(),
            "closed MPRIS connection must release the object"
        );
    }
}
