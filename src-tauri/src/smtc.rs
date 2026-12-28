//! Windows System Media Transport Controls (SMTC) integration.
//!
//! KAY remains a normal Player Core application. This module only:
//! - reads the existing `PlaybackStatus` stream for state/position/timeline;
//! - accepts the provider-agnostic metadata snapshot from the frontend;
//! - forwards OS button/seek requests through the existing frontend
//!   Player/Queue handlers via `system-media-command`.
//!
//! The native SMTC objects live on a dedicated MTA worker thread. State updates
//! are channel messages, so the UI and Player Core never touch WinRT directly.

use std::ffi::c_void;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::sync::mpsc::{self, Receiver, Sender};
use std::thread::JoinHandle;
use std::time::Duration;

use tauri::{AppHandle, Emitter, Manager};
use windows::Foundation::{TimeSpan, TypedEventHandler, Uri};
use windows::Media::{
    MediaPlaybackStatus, MediaPlaybackType, PlaybackPositionChangeRequestedEventArgs,
    SystemMediaTransportControls, SystemMediaTransportControlsButton,
    SystemMediaTransportControlsButtonPressedEventArgs, SystemMediaTransportControlsDisplayUpdater,
    SystemMediaTransportControlsTimelineProperties,
};
use windows::Storage::StorageFile;
use windows::Storage::Streams::RandomAccessStreamReference;
use windows::Win32::Foundation::HWND;
use windows::Win32::System::WinRT::{
    ISystemMediaTransportControlsInterop, RO_INIT_MULTITHREADED, RoInitialize, RoUninitialize,
};
use windows::core::{HSTRING, Result as WindowsResult, factory};

use crate::audio_frame::PlaybackStatus;
use crate::playback_service::PlaybackService;
use crate::system_media::{SYSTEM_MEDIA_COMMAND_EVENT, SystemMediaCommand, SystemMediaMetadata};

const SEEK_STEP_MS: u64 = 10_000;
const WINDOW_LABEL: &str = "main";

/// Small, platform-independent metadata shape used by the SMTC worker.
#[derive(Debug, Clone, PartialEq, Eq)]
struct SmtcMetadata {
    title: Option<String>,
    artist: Option<String>,
    album: Option<String>,
    duration_ms: Option<u64>,
    artwork: Option<ArtworkSource>,
    can_play: bool,
    can_pause: bool,
    can_seek: bool,
    can_go_next: bool,
    can_go_previous: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum ArtworkSource {
    Local(PathBuf),
    Remote(String),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum SmtcPlaybackState {
    Playing,
    Paused,
    Stopped,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct SmtcPlaybackSnapshot {
    state: SmtcPlaybackState,
    position_ms: u64,
    duration_ms: u64,
}

enum SmtcMessage {
    Metadata(SmtcMetadata),
    Playback(SmtcPlaybackSnapshot),
    Shutdown,
}

/// State registered with Tauri so Player Core and the frontend can enqueue
/// updates without touching WinRT.
pub(crate) struct SmtcRuntime {
    sender: Mutex<Option<Sender<SmtcMessage>>>,
    worker: Mutex<Option<JoinHandle<()>>>,
}

impl SmtcRuntime {
    fn send(&self, message: SmtcMessage) {
        let sender = self
            .sender
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some(sender) = sender.as_ref() {
            let _ = sender.send(message);
        }
    }
}

/// Start SMTC for the main KAY window. Failure is non-fatal: audio keeps
/// working even if the OS media layer cannot be initialized.
pub(crate) fn start(app: AppHandle) {
    let Some(window) = app.get_webview_window(WINDOW_LABEL) else {
        log::warn!("SMTC: main window unavailable; system media controls disabled");
        return;
    };
    let hwnd = match window.hwnd() {
        Ok(hwnd) => hwnd.0 as usize,
        Err(error) => {
            log::warn!("SMTC: main window HWND unavailable: {error}");
            return;
        }
    };

    let (sender, receiver) = mpsc::channel();
    let worker_app = app.clone();
    let worker = std::thread::Builder::new()
        .name("kay-smtc".to_string())
        .spawn(move || smtc_worker(worker_app, hwnd, receiver));

    match worker {
        Ok(worker) => {
            let runtime = SmtcRuntime {
                sender: Mutex::new(Some(sender)),
                worker: Mutex::new(Some(worker)),
            };
            if !app.manage(runtime) {
                log::warn!("SMTC: runtime was already managed");
            }
        }
        Err(error) => {
            log::warn!("SMTC: failed to start worker thread: {error}");
        }
    }
}

/// Stop the worker and detach the native SMTC handlers.
pub(crate) fn shutdown(app: &AppHandle) {
    let Some(runtime) = app.try_state::<SmtcRuntime>() else {
        return;
    };
    let sender = runtime
        .sender
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .take();
    if let Some(sender) = sender {
        let _ = sender.send(SmtcMessage::Shutdown);
    }
    let worker = runtime
        .worker
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .take();
    if let Some(worker) = worker {
        let _ = worker.join();
    }
}

/// Forward a Player Core status snapshot to SMTC.
pub(crate) fn notify_playback_status(app: &AppHandle, status: &PlaybackStatus) {
    let Some(runtime) = app.try_state::<SmtcRuntime>() else {
        return;
    };
    runtime.send(SmtcMessage::Playback(SmtcPlaybackSnapshot {
        state: playback_state(status),
        position_ms: status.position_ms.unwrap_or(0),
        duration_ms: status.duration_ms.unwrap_or(0),
    }));
}

/// Receive the provider-neutral metadata snapshot from the frontend.
#[tauri::command]
pub fn system_media_update_metadata(
    app: AppHandle,
    update: SystemMediaMetadata,
) -> Result<(), String> {
    let Some(runtime) = app.try_state::<SmtcRuntime>() else {
        return Ok(());
    };
    let artwork_dir = app
        .path()
        .app_data_dir()
        .map(|dir| dir.join("artwork"))
        .unwrap_or_default();
    runtime.send(SmtcMessage::Metadata(normalize_metadata(
        &update,
        &artwork_dir,
    )));
    Ok(())
}

fn smtc_worker(app: AppHandle, hwnd: usize, receiver: Receiver<SmtcMessage>) {
    let initialized = unsafe { RoInitialize(RO_INIT_MULTITHREADED).is_ok() };
    if !initialized {
        log::warn!("SMTC: WinRT initialization failed; system media controls disabled");
        return;
    }

    let controls = match SmtcControls::new(hwnd as *mut c_void, app) {
        Ok(controls) => controls,
        Err(error) => {
            log::warn!("SMTC: initialization failed: {error}");
            unsafe { RoUninitialize() };
            return;
        }
    };

    let mut controls = controls;
    let mut gate = SmtcSyncGate::default();
    let mut current_metadata: Option<SmtcMetadata> = None;
    let mut current_playback = SmtcPlaybackSnapshot {
        state: SmtcPlaybackState::Stopped,
        position_ms: 0,
        duration_ms: 0,
    };

    loop {
        match receiver.recv() {
            Ok(SmtcMessage::Metadata(metadata)) => {
                let changed = gate.accept_metadata(&metadata);
                if changed {
                    if let Err(error) = controls.apply_metadata(&metadata) {
                        log::warn!("SMTC: metadata update failed: {error}");
                    }
                    if let Some(duration_ms) = metadata.duration_ms {
                        current_playback.duration_ms = duration_ms;
                    }
                    current_metadata = Some(metadata);
                    if let Err(error) = controls.apply_playback(&current_playback) {
                        log::warn!("SMTC: timeline update failed: {error}");
                    }
                }
            }
            Ok(SmtcMessage::Playback(snapshot)) => {
                let mut snapshot = snapshot;
                if snapshot.duration_ms == 0 {
                    if let Some(metadata) = current_metadata.as_ref() {
                        snapshot.duration_ms = metadata.duration_ms.unwrap_or(0);
                    }
                }
                let changed = gate.accept_playback(&snapshot);
                if changed {
                    if let Err(error) = controls.apply_playback(&snapshot) {
                        log::warn!("SMTC: playback update failed: {error}");
                    }
                    current_playback = snapshot;
                }
            }
            Ok(SmtcMessage::Shutdown) | Err(_) => break,
        }
    }

    controls.shutdown();
    drop(controls);
    unsafe { RoUninitialize() };
}

/// Avoid repeated OS calls during heartbeat synchronization and avoid feeding
/// Player Core events back into SMTC as commands.
#[derive(Default)]
struct SmtcSyncGate {
    metadata: Option<SmtcMetadata>,
    playback: Option<SmtcPlaybackSnapshot>,
}

impl SmtcSyncGate {
    fn accept_metadata(&mut self, metadata: &SmtcMetadata) -> bool {
        if self.metadata.as_ref() == Some(metadata) {
            return false;
        }
        self.metadata = Some(metadata.clone());
        true
    }

    fn accept_playback(&mut self, playback: &SmtcPlaybackSnapshot) -> bool {
        if self.playback.as_ref() == Some(playback) {
            return false;
        }
        self.playback = Some(*playback);
        true
    }
}

/// Native SMTC handle plus its event registration tokens.
struct SmtcControls {
    controls: SystemMediaTransportControls,
    display_updater: SystemMediaTransportControlsDisplayUpdater,
    timeline: SystemMediaTransportControlsTimelineProperties,
    button_token: Option<i64>,
    position_token: Option<i64>,
}

impl SmtcControls {
    fn new(hwnd: *mut c_void, app: AppHandle) -> WindowsResult<Self> {
        let interop: ISystemMediaTransportControlsInterop =
            factory::<SystemMediaTransportControls, ISystemMediaTransportControlsInterop>()?;
        let controls: SystemMediaTransportControls = unsafe { interop.GetForWindow(HWND(hwnd)) }?;
        let display_updater = controls.DisplayUpdater()?;
        let timeline = SystemMediaTransportControlsTimelineProperties::new()?;

        let mut this = Self {
            controls,
            display_updater,
            timeline,
            button_token: None,
            position_token: None,
        };

        this.controls.SetIsEnabled(true)?;
        this.controls.SetIsPlayEnabled(false)?;
        this.controls.SetIsPauseEnabled(false)?;
        this.controls.SetIsStopEnabled(false)?;
        this.controls.SetIsNextEnabled(false)?;
        this.controls.SetIsPreviousEnabled(false)?;
        this.controls.SetIsFastForwardEnabled(false)?;
        this.controls.SetIsRewindEnabled(false)?;
        this.display_updater.SetType(MediaPlaybackType::Music)?;

        let button_app = app.clone();
        let button_handler = TypedEventHandler::new(
            move |_,
                  args: windows::core::Ref<
                '_,
                SystemMediaTransportControlsButtonPressedEventArgs,
            >| {
                let args = args.ok()?;
                let button = args.Button()?;
                let (position_ms, duration_ms) = current_playback_position(&button_app);
                if let Some(command) = command_for_button(button, position_ms, duration_ms) {
                    let _ = button_app.emit(SYSTEM_MEDIA_COMMAND_EVENT, command);
                }
                Ok(())
            },
        );
        this.button_token = Some(this.controls.ButtonPressed(&button_handler)?);

        let position_app = app;
        let position_handler = TypedEventHandler::new(
            move |_, args: windows::core::Ref<'_, PlaybackPositionChangeRequestedEventArgs>| {
                let args = args.ok()?;
                let requested = Duration::from(args.RequestedPlaybackPosition()?);
                let position_ms = requested.as_millis().min(u128::from(u64::MAX)) as u64;
                let _ = position_app.emit(
                    SYSTEM_MEDIA_COMMAND_EVENT,
                    SystemMediaCommand::Seek { position_ms },
                );
                Ok(())
            },
        );
        this.position_token = Some(
            this.controls
                .PlaybackPositionChangeRequested(&position_handler)?,
        );

        Ok(this)
    }

    fn apply_capabilities(&self, metadata: &SmtcMetadata) -> WindowsResult<()> {
        self.controls.SetIsPlayEnabled(metadata.can_play)?;
        self.controls.SetIsPauseEnabled(metadata.can_pause)?;
        self.controls
            .SetIsStopEnabled(metadata.can_play || metadata.can_pause)?;
        self.controls.SetIsNextEnabled(metadata.can_go_next)?;
        self.controls
            .SetIsPreviousEnabled(metadata.can_go_previous)?;
        self.controls.SetIsFastForwardEnabled(metadata.can_seek)?;
        self.controls.SetIsRewindEnabled(metadata.can_seek)?;
        Ok(())
    }

    fn apply_metadata(&mut self, metadata: &SmtcMetadata) -> WindowsResult<()> {
        // ClearAll removes a stale thumbnail when the next track has no cover.
        self.display_updater.ClearAll()?;
        self.display_updater.SetType(MediaPlaybackType::Music)?;

        let properties = self.display_updater.MusicProperties()?;
        if let Some(title) = metadata.title.as_deref() {
            properties.SetTitle(&HSTRING::from(title))?;
        }
        if let Some(artist) = metadata.artist.as_deref() {
            properties.SetArtist(&HSTRING::from(artist))?;
        }
        if let Some(album) = metadata.album.as_deref() {
            properties.SetAlbumTitle(&HSTRING::from(album))?;
        }

        if let Some(artwork) = metadata.artwork.as_ref() {
            let stream = match artwork {
                ArtworkSource::Local(path) => {
                    let file = StorageFile::GetFileFromPathAsync(&HSTRING::from(
                        path.as_os_str().to_string_lossy().as_ref(),
                    ))?
                    .join()?;
                    RandomAccessStreamReference::CreateFromFile(&file)?
                }
                ArtworkSource::Remote(url) => {
                    let uri = Uri::CreateUri(&HSTRING::from(url.as_str()))?;
                    RandomAccessStreamReference::CreateFromUri(&uri)?
                }
            };
            self.display_updater.SetThumbnail(&stream)?;
        }

        self.apply_capabilities(metadata)?;
        self.display_updater.Update()?;
        Ok(())
    }

    fn apply_playback(&self, playback: &SmtcPlaybackSnapshot) -> WindowsResult<()> {
        let status = match playback.state {
            SmtcPlaybackState::Playing => MediaPlaybackStatus::Playing,
            SmtcPlaybackState::Paused => MediaPlaybackStatus::Paused,
            SmtcPlaybackState::Stopped => MediaPlaybackStatus::Stopped,
        };
        self.controls.SetPlaybackStatus(status)?;

        let duration_ms = playback.duration_ms;
        let position_ms = if duration_ms > 0 {
            playback.position_ms.min(duration_ms)
        } else {
            playback.position_ms
        };
        let start = TimeSpan::default();
        let end = TimeSpan::from(Duration::from_millis(duration_ms));
        self.timeline.SetStartTime(start)?;
        self.timeline.SetMinSeekTime(start)?;
        self.timeline.SetEndTime(end)?;
        self.timeline.SetMaxSeekTime(end)?;
        self.timeline
            .SetPosition(TimeSpan::from(Duration::from_millis(position_ms)))?;
        self.controls.UpdateTimelineProperties(&self.timeline)?;
        Ok(())
    }

    fn shutdown(&mut self) {
        let _ = self.controls.SetIsEnabled(false);
        if let Some(token) = self.button_token.take() {
            let _ = self.controls.RemoveButtonPressed(token);
        }
        if let Some(token) = self.position_token.take() {
            let _ = self.controls.RemovePlaybackPositionChangeRequested(token);
        }
    }
}

fn current_playback_position(app: &AppHandle) -> (u64, u64) {
    let Some(service) = app.try_state::<PlaybackService>() else {
        return (0, 0);
    };
    let status = service.status();
    (
        status.position_ms.unwrap_or(0),
        status.duration_ms.unwrap_or(0),
    )
}

fn command_for_button(
    button: SystemMediaTransportControlsButton,
    position_ms: u64,
    duration_ms: u64,
) -> Option<SystemMediaCommand> {
    if button == SystemMediaTransportControlsButton::Play {
        Some(SystemMediaCommand::Play)
    } else if button == SystemMediaTransportControlsButton::Pause {
        Some(SystemMediaCommand::Pause)
    } else if button == SystemMediaTransportControlsButton::Stop {
        Some(SystemMediaCommand::Stop)
    } else if button == SystemMediaTransportControlsButton::Next {
        Some(SystemMediaCommand::Next)
    } else if button == SystemMediaTransportControlsButton::Previous {
        Some(SystemMediaCommand::Previous)
    } else if button == SystemMediaTransportControlsButton::FastForward {
        relative_seek(position_ms, duration_ms, true)
            .map(|position_ms| SystemMediaCommand::Seek { position_ms })
    } else if button == SystemMediaTransportControlsButton::Rewind {
        relative_seek(position_ms, duration_ms, false)
            .map(|position_ms| SystemMediaCommand::Seek { position_ms })
    } else {
        None
    }
}

fn relative_seek(position_ms: u64, duration_ms: u64, forward: bool) -> Option<u64> {
    if duration_ms == 0 {
        return None;
    }
    let target = if forward {
        position_ms.saturating_add(SEEK_STEP_MS)
    } else {
        position_ms.saturating_sub(SEEK_STEP_MS)
    };
    Some(target.min(duration_ms))
}

fn playback_state(status: &PlaybackStatus) -> SmtcPlaybackState {
    if status.running {
        SmtcPlaybackState::Playing
    } else if status.error.is_some()
        || status.ended
        || status.load_id == 0
        || status.position_ms.unwrap_or(0) == 0
    {
        SmtcPlaybackState::Stopped
    } else {
        SmtcPlaybackState::Paused
    }
}

fn normalize_metadata(update: &SystemMediaMetadata, artwork_dir: &Path) -> SmtcMetadata {
    let artist = clean_optional(update.artist.as_deref()).or_else(|| {
        update
            .artists
            .iter()
            .find_map(|artist| clean_optional(Some(artist.as_str())))
    });
    let artwork = update
        .artwork_key
        .as_deref()
        .and_then(|key| resolve_local_artwork(artwork_dir, key))
        .map(ArtworkSource::Local)
        .or_else(|| {
            update
                .artwork_url
                .as_deref()
                .and_then(validate_remote_artwork)
        });

    SmtcMetadata {
        title: clean_optional(update.title.as_deref()),
        artist,
        album: clean_optional(update.album.as_deref()),
        duration_ms: update.duration_ms.filter(|duration| *duration > 0),
        artwork,
        can_play: update.can_play.unwrap_or(false),
        can_pause: update.can_pause.unwrap_or(false),
        can_seek: update.can_seek.unwrap_or(false),
        can_go_next: update.can_go_next.unwrap_or(false),
        can_go_previous: update.can_go_previous.unwrap_or(false),
    }
}

fn clean_optional(value: Option<&str>) -> Option<String> {
    value
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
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

fn validate_remote_artwork(raw: &str) -> Option<ArtworkSource> {
    let url = url::Url::parse(raw.trim()).ok()?;
    if url.scheme() != "https"
        || !url.username().is_empty()
        || url.password().is_some()
        || url.host_str().map(str::is_empty).unwrap_or(true)
    {
        return None;
    }
    Some(ArtworkSource::Remote(url.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::audio_frame::{AudioFrameSource, PlaybackStatus};

    fn status(running: bool, position_ms: Option<u64>) -> PlaybackStatus {
        let mut status = PlaybackStatus::stopped(None, 0, AudioFrameSource::Live);
        status.running = running;
        status.position_ms = position_ms;
        status.load_id = 7;
        status
    }

    fn metadata() -> SystemMediaMetadata {
        SystemMediaMetadata {
            track_key: Some("track-1".to_string()),
            title: Some("  Test title  ".to_string()),
            artist: Some("Test artist".to_string()),
            artists: vec!["Test artist".to_string()],
            album: Some("Test album".to_string()),
            duration_ms: Some(180_000),
            artwork_key: Some("cover.jpg".to_string()),
            artwork_url: None,
            can_play: Some(true),
            can_pause: Some(true),
            can_seek: Some(true),
            can_go_next: Some(false),
            can_go_previous: Some(true),
            loop_status: Some("None".to_string()),
            shuffle: Some(false),
        }
    }

    #[test]
    fn maps_player_core_playback_states() {
        assert_eq!(
            playback_state(&status(true, Some(1_000))),
            SmtcPlaybackState::Playing
        );
        assert_eq!(
            playback_state(&status(false, Some(1_000))),
            SmtcPlaybackState::Paused
        );
        assert_eq!(
            playback_state(&status(false, None)),
            SmtcPlaybackState::Stopped
        );

        let mut ended = status(false, Some(1_000));
        ended.ended = true;
        assert_eq!(playback_state(&ended), SmtcPlaybackState::Stopped);

        let mut failed = status(false, Some(1_000));
        failed.error = Some("pipeline error".to_string());
        assert_eq!(playback_state(&failed), SmtcPlaybackState::Stopped);
    }

    #[test]
    fn maps_track_metadata_and_missing_fields() {
        let dir = std::env::temp_dir().join(format!("kay-smtc-{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);
        let _ = std::fs::write(dir.join("cover.jpg"), [0_u8, 1, 2]);
        let converted = normalize_metadata(&metadata(), &dir);
        assert_eq!(converted.title.as_deref(), Some("Test title"));
        assert_eq!(converted.artist.as_deref(), Some("Test artist"));
        assert_eq!(converted.album.as_deref(), Some("Test album"));
        assert_eq!(converted.duration_ms, Some(180_000));
        assert_eq!(
            converted.artwork,
            Some(ArtworkSource::Local(dir.join("cover.jpg")))
        );
        assert!(converted.can_play);
        assert!(!converted.can_go_next);

        let mut partial = metadata();
        partial.title = Some("   ".to_string());
        partial.artist = Some(String::new());
        partial.artists.clear();
        partial.album = None;
        let converted = normalize_metadata(&partial, &dir);
        assert_eq!(converted.title, None);
        assert_eq!(converted.artist, None);
        assert_eq!(converted.album, None);
        let _ = std::fs::remove_file(dir.join("cover.jpg"));
        let _ = std::fs::remove_dir(dir);
    }

    #[test]
    fn missing_or_unsafe_cover_is_omitted() {
        let mut update = metadata();
        update.artwork_key = None;
        update.artwork_url = Some("http://example.com/cover.jpg".to_string());
        let converted = normalize_metadata(&update, Path::new("unused"));
        assert_eq!(converted.artwork, None);

        update.artwork_key = Some("../cover.jpg".to_string());
        let converted = normalize_metadata(&update, Path::new("unused"));
        assert_eq!(converted.artwork, None);
    }

    #[test]
    fn maps_system_buttons_to_existing_frontend_actions() {
        use SystemMediaTransportControlsButton as Button;
        assert_eq!(
            command_for_button(Button::Play, 0, 0),
            Some(SystemMediaCommand::Play)
        );
        assert_eq!(
            command_for_button(Button::Pause, 0, 0),
            Some(SystemMediaCommand::Pause)
        );
        assert_eq!(
            command_for_button(Button::Stop, 0, 0),
            Some(SystemMediaCommand::Stop)
        );
        assert_eq!(
            command_for_button(Button::Next, 0, 0),
            Some(SystemMediaCommand::Next)
        );
        assert_eq!(
            command_for_button(Button::Previous, 0, 0),
            Some(SystemMediaCommand::Previous)
        );
        assert_eq!(
            command_for_button(Button::FastForward, 10_000, 60_000),
            Some(SystemMediaCommand::Seek {
                position_ms: 20_000
            })
        );
        assert_eq!(
            command_for_button(Button::Rewind, 10_000, 60_000),
            Some(SystemMediaCommand::Seek { position_ms: 0 })
        );
        assert_eq!(command_for_button(Button::FastForward, 0, 0), None);
    }

    #[test]
    fn repeated_player_sync_does_not_republish() {
        let mut gate = SmtcSyncGate::default();
        let update = metadata();
        let normalized = normalize_metadata(&update, Path::new("unused"));
        assert!(gate.accept_metadata(&normalized));
        assert!(!gate.accept_metadata(&normalized));

        let snapshot = SmtcPlaybackSnapshot {
            state: SmtcPlaybackState::Playing,
            position_ms: 1_000,
            duration_ms: 60_000,
        };
        assert!(gate.accept_playback(&snapshot));
        assert!(!gate.accept_playback(&snapshot));
    }

    #[test]
    fn seek_command_matches_frontend_contract() {
        let command = SystemMediaCommand::Seek {
            position_ms: 12_345,
        };
        let json = serde_json::to_value(command).expect("serialize seek");
        assert_eq!(json["action"], "seek");
        assert_eq!(json["positionMs"], 12_345);
    }
}
