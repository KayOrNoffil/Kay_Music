pub mod audio_frame;
pub mod audio_pipeline;
pub mod audio_ring;
pub mod audio_tap;
pub mod block_assembler;
pub mod credential_store;
pub mod demo_audio;
pub mod diagnostics;
pub mod dsp;
pub mod emitter;
pub mod gstreamer_runtime;
pub mod gst_pipeline;
pub mod gst_tap;
pub mod visual_stream_diag;
pub mod library_scan;
pub mod library_store;
pub mod metadata_reader;
#[cfg(target_os = "linux")]
pub mod mpris;
pub mod playback_service;
pub mod playback_source;
pub mod playlists_store;
pub mod soundcloud;
pub mod soundcloud_artwork;
#[cfg(target_os = "windows")]
pub mod smtc;
pub mod system_media;
pub mod vk;
pub mod vk_artwork;
pub mod vk_library;
pub mod vk_library_store;
pub mod vk_playlist_store;
pub mod vk_playlists;
pub mod vk_web02;

use std::sync::Mutex;

use audio_frame::{AUDIO_STATUS_EVENT, PlaybackStatus};
use emitter::TauriEventSink;
use gst_pipeline::{AudioSinkKind, GstPipeline};
use library_store::LibraryDocument;
use playback_service::PlaybackService;
use playlists_store::PlaylistsDocument;
use tauri::{Emitter, Manager};
use tauri_plugin_dialog::DialogExt;

/// Serializes DEMO <-> LIVE source transitions so the two engines cannot both
/// start or stop each other in an interleaved order.
#[derive(Default)]
pub struct SourceGate(Mutex<()>);

fn with_source_gate<T>(
    app: &tauri::AppHandle,
    work: impl FnOnce(&tauri::AppHandle) -> Result<T, String>,
) -> Result<T, String> {
    let gate = app.state::<SourceGate>();
    let _guard = gate
        .0
        .lock()
        .map_err(|_| "source gate mutex is poisoned".to_string())?;
    work(app)
}

async fn run_blocking<T, F>(app: tauri::AppHandle, work: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce(tauri::AppHandle) -> Result<T, String> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(move || work(app))
        .await
        .map_err(|error| format!("background playback task failed: {error}"))?
}

#[tauri::command]
fn greet(name: &str) -> String {
    format!("Hello, {name}! You've been greeted from Rust!")
}

/// Loads and starts a real audio file. Stops synthetic DEMO audio first.
/// The monotonic load id is reserved synchronously here, before the blocking
/// task is dispatched, so a newer request supersedes an older one even if the
/// blocking pool runs them out of order.
#[tauri::command]
async fn load_track(app: tauri::AppHandle, uri: String) -> Result<PlaybackStatus, String> {
    let load_id = app.state::<PlaybackService>().reserve_load_id();
    let status_app = app.clone();
    let result = run_blocking(app, move |app| {
        with_source_gate(&app, |app| {
            app.state::<demo_audio::DemoAudioController>().stop_all();
            app.state::<PlaybackService>().load_with_id(load_id, &uri)
        })
    })
    .await;
    match result {
        Ok(status) => Ok(status),
        Err(error) => {
            // A real failed load (missing file/decode error) has already
            // published an error PlaybackStatus carrying its own load_id and
            // trackPath. Return that status so the frontend/queue can correlate
            // the failure by loadId. A superseded attempt has no status for
            // this load_id and stays an Err.
            let status = status_app.state::<PlaybackService>().status();
            if status.load_id == load_id && status.error.is_some() {
                Ok(status)
            } else {
                Err(error)
            }
        }
    }
}

#[tauri::command]
async fn pause_track(app: tauri::AppHandle) -> Result<PlaybackStatus, String> {
    run_blocking(app, |app| app.state::<PlaybackService>().pause()).await
}

#[tauri::command]
async fn resume_track(app: tauri::AppHandle) -> Result<PlaybackStatus, String> {
    run_blocking(app, |app| app.state::<PlaybackService>().resume()).await
}

#[tauri::command]
async fn seek_track(app: tauri::AppHandle, position_ms: u64) -> Result<PlaybackStatus, String> {
    run_blocking(app, move |app| {
        app.state::<PlaybackService>().seek(position_ms)
    })
    .await
}

#[tauri::command]
async fn set_volume(app: tauri::AppHandle, volume: f32) -> Result<PlaybackStatus, String> {
    run_blocking(app, move |app| {
        app.state::<PlaybackService>().set_volume(volume)
    })
    .await
}

#[tauri::command]
async fn stop_track(app: tauri::AppHandle) -> Result<PlaybackStatus, String> {
    run_blocking(app, |app| app.state::<PlaybackService>().stop()).await
}

#[tauri::command]
fn track_status(app: tauri::AppHandle) -> Result<PlaybackStatus, String> {
    Ok(app.state::<PlaybackService>().status())
}

/// Diagnostic-only, read-only snapshot of the GStreamer visual branch.
#[tauri::command]
fn visual_stream_diag(
    app: tauri::AppHandle,
) -> Result<gst_pipeline::VisualStreamSnapshot, String> {
    app.state::<PlaybackService>().visual_stream_diag()
}

/// Opens the native folder picker; the user may select several folders at once.
/// The blocking dialog call runs on the blocking pool like every other
/// long-running command, never on an async worker or the main thread.
#[tauri::command]
async fn pick_music_folders(app: tauri::AppHandle) -> Result<Vec<String>, String> {
    run_blocking(app, |app| {
        let folders = app
            .dialog()
            .file()
            .set_title("Add music folders")
            .blocking_pick_folders();
        Ok(folders
            .unwrap_or_default()
            .into_iter()
            .map(|file| file.to_string())
            .collect())
    })
    .await
}

/// Absolute filesystem path of a cached artwork file (for the asset protocol).
#[tauri::command]
fn artwork_file_path(app: tauri::AppHandle, key: String) -> Result<String, String> {
    if key.contains("..") || key.contains('/') || key.contains('\\') {
        return Err("invalid artwork key".to_string());
    }
    let path = artwork_cache_dir(&app)?.join(&key);
    if !path.exists() {
        return Err(format!("artwork not found: {key}"));
    }
    Ok(path.to_string_lossy().to_string())
}

/// Rich load result for playlists: missing/empty/corrupted/unreadable stay
/// distinct so the frontend never mistakes a read failure for an empty list.
#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct PlaylistsLoadResponse {
    status: String,
    document: Option<PlaylistsDocument>,
    error: Option<String>,
    path: String,
}

#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct PlaylistsRecoveryOutcome {
    backup_path: Option<String>,
    document: PlaylistsDocument,
}

/// Loads the persisted playlists with explicit load-state classification.
#[tauri::command]
async fn playlists_get(app: tauri::AppHandle) -> Result<PlaylistsLoadResponse, String> {
    run_blocking(app, |app| {
        let store = app.state::<playlists_store::PlaylistsStore>();
        store.with_locked_dir(|dir| {
            let target = playlists_store::playlists_file_path(dir);
            let target_string = target.to_string_lossy().to_string();
            let response = match playlists_store::load_outcome(dir) {
                playlists_store::PlaylistsLoadOutcome::Loaded(document) => {
                    let status = if document.playlists.is_empty() {
                        "empty"
                    } else {
                        "loaded"
                    };
                    PlaylistsLoadResponse {
                        status: status.to_string(),
                        document: Some(document),
                        error: None,
                        path: target_string,
                    }
                }
                playlists_store::PlaylistsLoadOutcome::Missing(document) => PlaylistsLoadResponse {
                    status: "missing".to_string(),
                    document: Some(document),
                    error: None,
                    path: target_string,
                },
                playlists_store::PlaylistsLoadOutcome::Corrupted { path, error } => {
                    PlaylistsLoadResponse {
                        status: "corrupted".to_string(),
                        document: None,
                        error: Some(error),
                        path,
                    }
                }
                playlists_store::PlaylistsLoadOutcome::Unreadable(error) => PlaylistsLoadResponse {
                    status: "unreadable".to_string(),
                    document: None,
                    error: Some(error),
                    path: target_string,
                },
            };
            Ok(response)
        })
    })
    .await
}

/// Persists the playlists document sent by the frontend (atomic write).
/// Refuses to overwrite a corrupted/unreadable file: explicit recovery is
/// required so raw bytes remain recoverable.
#[tauri::command]
async fn playlists_set(app: tauri::AppHandle, document: PlaylistsDocument) -> Result<(), String> {
    if document.schema_version != playlists_store::PLAYLISTS_SCHEMA_VERSION {
        return Err(format!(
            "unsupported playlists schema version {}",
            document.schema_version
        ));
    }
    run_blocking(app, move |app| {
        let store = app.state::<playlists_store::PlaylistsStore>();
        store.with_locked_dir(|dir| {
            match playlists_store::load_outcome(dir) {
                playlists_store::PlaylistsLoadOutcome::Corrupted { path, error } => {
                    return Err(format!(
                        "refusing to overwrite corrupted playlists file {path}: {error}; explicit recovery required"
                    ));
                }
                playlists_store::PlaylistsLoadOutcome::Unreadable(error) => {
                    return Err(format!(
                        "refusing to overwrite unreadable playlists file: {error}"
                    ));
                }
                _ => {}
            }
            playlists_store::save(dir, &document).map_err(|error| error.to_string())
        })
    })
    .await
}

/// Explicit recovery path: verify a raw backup of the existing file, then
/// atomically write a fresh empty document. Never runs automatically.
#[tauri::command]
async fn playlists_reset_corrupted(
    app: tauri::AppHandle,
) -> Result<PlaylistsRecoveryOutcome, String> {
    run_blocking(app, |app| {
        let store = app.state::<playlists_store::PlaylistsStore>();
        store.with_locked_dir(|dir| {
            let backup =
                playlists_store::backup_corrupted(dir).map_err(|error| error.to_string())?;
            let document = playlists_store::empty_document();
            playlists_store::save(dir, &document).map_err(|error| error.to_string())?;
            Ok(PlaylistsRecoveryOutcome {
                backup_path: backup.map(|path| path.to_string_lossy().to_string()),
                document,
            })
        })
    })
    .await
}

/// Serializes all library mutations for one app instance.
fn with_library_lock<T>(
    app: &tauri::AppHandle,
    work: impl FnOnce() -> Result<T, String>,
) -> Result<T, String> {
    app.state::<library_store::LibraryStore>().with_lock(work)
}

/// Loads the persisted library. A missing file is an empty library; a
/// corrupted document is surfaced as an error string for the UI.
#[tauri::command]
async fn library_get(app: tauri::AppHandle) -> Result<LibraryDocument, String> {
    run_blocking(app, |app| {
        with_library_lock(&app, || {
            let dir = app
                .path()
                .app_data_dir()
                .map_err(|error| format!("app data dir unavailable: {error}"))?;
            library_store::load(&dir)
                .map(|document| library_store::with_folders_from_tracks(&document))
                .map_err(|error| error.to_string())
        })
    })
    .await
}

/// Targeted duration persistence for Batch 1: updates only one track's
/// duration in the persisted document instead of writing a stale full
/// frontend snapshot over the whole library. Full read-modify-write
/// serialization across all library commands is intentionally deferred to
/// Batch 3 (QA-010).
#[tauri::command]
async fn library_set_track_duration(
    app: tauri::AppHandle,
    path: String,
    duration_ms: u64,
) -> Result<bool, String> {
    run_blocking(app, move |app| {
        with_library_lock(&app, || {
            let document = read_document(&app)?;
            let Some(updated) = library_store::set_track_duration(&document, &path, duration_ms)
            else {
                return Ok(false);
            };
            persist_document(&app, &updated)?;
            Ok(true)
        })
    })
    .await
}

/// Recursively scans one folder on disk. Audio files are only stat-ed, never
/// opened or decoded, so large libraries scan without loading audio data.
#[tauri::command]
fn library_scan_folder(folder: String) -> Result<library_scan::ScanOutcome, String> {
    let path = std::path::PathBuf::from(&folder);
    if !path.is_dir() {
        return Err(format!("not a folder: {folder}"));
    }
    Ok(library_scan::scan_folder(&path))
}

/// Progress payload for long library operations.
#[derive(Clone, serde::Serialize)]
struct LibraryProgress {
    folder: String,
    files_found: usize,
    dirs_visited: usize,
    finished: bool,
}

const LIBRARY_PROGRESS_EVENT: &str = "library-scan-progress";

/// What one import/rescan pass changed, plus the resulting document.
#[derive(Clone, serde::Serialize)]
struct ImportOutcome {
    added: usize,
    updated: usize,
    removed: usize,
    issues: Vec<library_scan::WalkIssue>,
    document: LibraryDocument,
}

fn artwork_cache_dir(app: &tauri::AppHandle) -> Result<std::path::PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|error| format!("app data dir unavailable: {error}"))?;
    Ok(dir.join("artwork"))
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0)
}

/// P4: enrich scanned files with tags + artwork (non-fatal per file).
fn enrich_with_metadata(
    mut outcome: library_scan::ScanOutcome,
    cache_dir: &Path2,
) -> library_scan::ScanOutcome {
    let mut files = outcome.files;
    let issues =
        metadata_reader::read_tags_for_files(&mut files, cache_dir, 8 * 1024 * 1024, |_| {});
    outcome.files = files;
    outcome.issues.extend(issues);
    outcome
}

use std::path::Path as Path2;

fn scan_with_events(
    app: &tauri::AppHandle,
    folder: &str,
) -> Result<library_scan::ScanOutcome, String> {
    let path = std::path::PathBuf::from(folder);
    if !path.is_dir() {
        return Err(format!("not a folder: {folder}"));
    }
    let progress_app = app.clone();
    let folder_name = folder.to_string();
    Ok(library_scan::scan_folder_with_progress(
        &path,
        move |files, dirs| {
            if files % 32 == 0 {
                let _ = progress_app.emit(
                    LIBRARY_PROGRESS_EVENT,
                    LibraryProgress {
                        folder: folder_name.clone(),
                        files_found: files,
                        dirs_visited: dirs,
                        finished: false,
                    },
                );
            }
        },
    ))
}

fn persist_document(app: &tauri::AppHandle, document: &LibraryDocument) -> Result<(), String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|error| format!("app data dir unavailable: {error}"))?;
    library_store::save(&dir, document).map_err(|error| error.to_string())
}

fn read_document(app: &tauri::AppHandle) -> Result<LibraryDocument, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|error| format!("app data dir unavailable: {error}"))?;
    library_store::load(&dir)
        .map(|document| library_store::with_folders_from_tracks(&document))
        .map_err(|error| error.to_string())
}

/// P4.3: re-read tags for the given paths (empty = every track), replacing
/// previously stored tag values. Never touches the audio files themselves.
#[tauri::command]
async fn library_reread_metadata(
    app: tauri::AppHandle,
    paths: Option<Vec<String>>,
) -> Result<LibraryDocument, String> {
    run_blocking(app.clone(), move |app| {
        with_library_lock(&app, || {
            let mut document = read_document(&app)?;
            let cache_dir = artwork_cache_dir(&app)?;
            let selection: Vec<String> = paths
                .filter(|list| !list.is_empty())
                .unwrap_or_else(|| document.tracks.iter().map(|t| t.path.clone()).collect());
            let mut issues: Vec<library_scan::WalkIssue> = Vec::new();
            for path in &selection {
                let outcome =
                    metadata_reader::read_file_tags(std::path::Path::new(path), 8 * 1024 * 1024);
                match outcome {
                    Ok(result) => {
                        if let Some(track) = document.tracks.iter_mut().find(|t| &t.path == path) {
                            if let Err(error) =
                                library_store::apply_reread_outcome(track, Ok(result), &cache_dir)
                            {
                                issues.push(library_scan::WalkIssue {
                                    path: path.clone(),
                                    error,
                                });
                            }
                        }
                    }
                    Err(error) => issues.push(library_scan::WalkIssue {
                        path: path.clone(),
                        error,
                    }),
                }
            }
            persist_document(&app, &document)?;
            if !issues.is_empty() {
                let _ = app.emit(
                    "library-scan-progress",
                    LibraryProgress {
                        folder: format!("reread: {} issue(s)", issues.len()),
                        files_found: 0,
                        dirs_visited: 0,
                        finished: true,
                    },
                );
            }
            Ok(document)
        })
    })
    .await
}

/// Adds a folder to the library: scan, merge, persist. Safe to repeat —
/// re-importing the same folder only updates/extends the existing entries.
#[tauri::command]
async fn library_import_folder(
    app: tauri::AppHandle,
    folder: String,
) -> Result<ImportOutcome, String> {
    run_blocking(app.clone(), move |app| {
        with_library_lock(&app, || {
            let mut document = read_document(&app)?;
            let mut outcome =
                enrich_with_metadata(scan_with_events(&app, &folder)?, &artwork_cache_dir(&app)?);
            // Register the folder BEFORE building the result: the document we
            // persist and hand to the frontend must always carry the folder.
            if document.folders.iter().all(|known| known.path != folder) {
                document.folders.push(library_store::LibraryFolder {
                    path: folder.clone(),
                    added_at_ms: now_ms(),
                });
            }
            let merge = library_store::merge_scan(
                &document,
                &folder,
                &mut outcome.files,
                now_ms(),
                &artwork_cache_dir(&app)?,
            );
            let result = ImportOutcome {
                added: merge.added.len(),
                updated: merge.updated.len(),
                removed: merge.removed.len(),
                issues: outcome.issues.clone(),
                document: library_store::apply_merge(&document, &merge),
            };
            document = result.document.clone();
            persist_document(&app, &document)?;
            let _ = app.emit(
                LIBRARY_PROGRESS_EVENT,
                LibraryProgress {
                    folder,
                    files_found: outcome.files.len(),
                    dirs_visited: outcome.visited_dirs,
                    finished: true,
                },
            );
            Ok(result)
        })
    })
    .await
}

/// Removes one imported folder and all tracks imported from it, then persists.
#[tauri::command]
async fn library_remove_folder(
    app: tauri::AppHandle,
    folder: String,
) -> Result<LibraryDocument, String> {
    run_blocking(app.clone(), move |app| {
        with_library_lock(&app, || {
            let document = read_document(&app)?;
            let cleaned = library_store::without_folder(&document, &folder);
            persist_document(&app, &cleaned)?;
            Ok(cleaned)
        })
    })
    .await
}

/// Re-scans every imported folder: finds new files, refreshes changed ones,
/// and drops entries whose files disappeared. Persists the result once.
#[tauri::command]
async fn library_rescan(app: tauri::AppHandle) -> Result<ImportOutcome, String> {
    run_blocking(app.clone(), move |app| {
        with_library_lock(&app, || {
            let mut document = read_document(&app)?;
            let folders = document.folders.clone();
            let mut total = ImportOutcome {
                added: 0,
                updated: 0,
                removed: 0,
                issues: Vec::new(),
                document: document.clone(),
            };
            for folder in &folders {
                let mut outcome = enrich_with_metadata(
                    scan_with_events(&app, &folder.path)?,
                    &artwork_cache_dir(&app)?,
                );
                let merge = library_store::merge_scan(
                    &document,
                    &folder.path,
                    &mut outcome.files,
                    now_ms(),
                    &artwork_cache_dir(&app)?,
                );
                document = library_store::apply_merge(&document, &merge);
                total.added += merge.added.len();
                total.updated += merge.updated.len();
                total.removed += merge.removed.len();
                total.issues.extend(outcome.issues.clone());
            }
            total.document = document.clone();
            persist_document(&app, &document)?;
            let _ = app.emit(
                LIBRARY_PROGRESS_EVENT,
                LibraryProgress {
                    folder: String::new(),
                    files_found: document.tracks.len(),
                    dirs_visited: folders.len(),
                    finished: true,
                },
            );
            Ok(total)
        })
    })
    .await
}

/// Starts synthetic DEMO audio, stopping any LIVE track first.
#[tauri::command(rename = "start_demo_audio")]
async fn start_demo_audio_live(
    app: tauri::AppHandle,
    client_id: String,
) -> Result<demo_audio::DemoStatus, String> {
    run_blocking(app, move |app| {
        with_source_gate(&app, |app| {
            app.state::<PlaybackService>().stop()?;
            let status = app
                .state::<demo_audio::DemoAudioController>()
                .start(app.clone(), client_id)?;
            let _ = app.emit(AUDIO_STATUS_EVENT, &status);
            Ok(status)
        })
    })
    .await
}

fn vk_provider_from_state(
    app: &tauri::AppHandle,
) -> Result<std::sync::Arc<vk::VkProvider>, String> {
    app.try_state::<std::sync::Arc<vk::VkProvider>>()
        .map(|state| state.inner().clone())
        .ok_or_else(|| "VK provider is unavailable".to_string())
}

/// Loads the persisted VK library document (separate from local library.json).
#[tauri::command]
async fn vk_library_get(
    app: tauri::AppHandle,
) -> Result<vk_library_store::VkLibraryDocument, String> {
    run_blocking(app, |app| {
        let state = app.state::<vk_library::VkLibraryState>();
        state
            .store
            .with_locked_dir(|dir| vk_library_store::load(dir).map_err(|error| error.to_string()))
    })
    .await
}

/// Read-only import/sync of the user's personal VK audio library via
/// `audio.get`. Fetching is async, sequential (bounded concurrency) and
/// cancellable; persistence runs on the blocking pool. Existing local tracks
/// and playlists are never modified.
#[tauri::command]
async fn vk_library_import(
    app: tauri::AppHandle,
) -> Result<vk_library_store::VkImportOutcome, String> {
    let provider = vk_provider_from_state(&app)?;
    let token = app.state::<vk_library::VkLibraryState>().begin_import()?;
    let token_id = token.id;
    let progress_app = app.clone();
    let fetch = vk_library::fetch_library(&provider, &token.cancel, move |progress| {
        let _ = progress_app.emit(vk_library::VK_LIBRARY_PROGRESS_EVENT, progress);
    })
    .await;
    let now = now_ms();
    let result = run_blocking(app.clone(), move |app| {
        let state = app.state::<vk_library::VkLibraryState>();
        state.store.with_locked_dir(|dir| {
            let existing = vk_library_store::load(dir).map_err(|error| error.to_string())?;
            let input = vk_library_store::VkImportInput {
                items: &fetch.items,
                complete: fetch.complete,
                cancelled: fetch.cancelled,
                error: fetch.error.as_deref(),
                reported_total: fetch.reported_total,
                returned_count: fetch.returned_count,
                pages: fetch.pages,
                invalid_skipped: fetch.skipped,
            };
            let outcome = vk_library_store::apply_import(&existing, &input, now);
            vk_library_store::save(dir, &outcome.document).map_err(|error| error.to_string())?;
            Ok(outcome)
        })
    })
    .await;
    app.state::<vk_library::VkLibraryState>()
        .finish_import(token_id);
    result
}

#[tauri::command]
fn vk_library_cancel(app: tauri::AppHandle) -> bool {
    app.state::<vk_library::VkLibraryState>().cancel_active()
}

async fn load_vk_library_document(
    app: tauri::AppHandle,
) -> Result<vk_library_store::VkLibraryDocument, String> {
    run_blocking(app, |app| {
        let state = app.state::<vk_library::VkLibraryState>();
        state
            .store
            .with_locked_dir(|dir| vk_library_store::load(dir).map_err(|error| error.to_string()))
    })
    .await
}

/// Current KAY snapshot of whether a track belongs to VK My Music.
/// `verify=true` additionally checks the exact stored library copy through a
/// read-only `audio.get?audio_ids=` call; transient VK errors are reported in
/// `error` while the cached state stays available for retry.
#[tauri::command]
async fn vk_collection_state(
    app: tauri::AppHandle,
    track_ref: String,
    file_id: Option<String>,
    verify: Option<bool>,
) -> Result<vk_library_store::VkCollectionState, String> {
    let parsed = vk::VkTrackRef::parse(&track_ref).map_err(|error| error.to_string())?;
    let document = load_vk_library_document(app.clone()).await?;
    let mut state = vk_library_store::collection_state(&document, parsed, file_id.as_deref());
    if verify.unwrap_or(false) {
        let provider = vk_provider_from_state(&app)?;
        let candidate_ref = state.library_track_id.as_deref().and_then(|track_id| {
            document
                .tracks
                .iter()
                .find(|track| track.id == track_id)
                .map(|track| track.track_ref)
        });
        let check_ref = candidate_ref.unwrap_or(parsed);
        match provider.library_contains_exact(&check_ref).await {
            Ok(found) => {
                state.verified_with_vk = true;
                if candidate_ref.is_some() || found {
                    state.in_my_music = found;
                }
            }
            Err(error) => {
                state.error = Some(error.to_string());
            }
        }
    }
    Ok(state)
}

/// Adds a source VK track to the user's My Music via read/write `audio.add`.
/// A local state check + per-track action guard prevent duplicate VK copies;
/// the local KAY library/playlists/queue are never touched.
#[tauri::command]
async fn vk_collection_add(
    app: tauri::AppHandle,
    track_ref: String,
    file_id: Option<String>,
) -> Result<vk_library_store::VkLibraryAddOutcome, String> {
    let requested = vk::VkTrackRef::parse(&track_ref).map_err(|error| error.to_string())?;
    let provider = vk_provider_from_state(&app)?;
    let action_key = format!("vk:{}:{}", requested.owner_id, requested.audio_id);
    app.state::<vk_library::VkLibraryState>()
        .begin_action(&action_key)?;
    let result: Result<vk_library_store::VkLibraryAddOutcome, String> = async {
        let document = load_vk_library_document(app.clone()).await?;
        let state = vk_library_store::collection_state(&document, requested, file_id.as_deref());
        if state.in_my_music {
            if let Some(track_id) = state.library_track_id {
                return Ok(vk_library_store::VkLibraryAddOutcome {
                    already_added: true,
                    track_id,
                    document,
                });
            }
        }
        let source_ref = vk_library_store::resolve_add_source_ref(&document, requested);
        let fetched = provider
            .add_to_library(&source_ref)
            .await
            .map_err(|error| error.to_string())?;
        let now = now_ms();
        run_blocking(app.clone(), move |app| {
            let state = app.state::<vk_library::VkLibraryState>();
            state.store.with_locked_dir(|dir| {
                let existing = vk_library_store::load(dir).map_err(|error| error.to_string())?;
                let outcome =
                    vk_library_store::apply_added_track(&existing, source_ref, &fetched.track, now);
                if !outcome.already_added {
                    vk_library_store::save(dir, &outcome.document)
                        .map_err(|error| error.to_string())?;
                }
                Ok(outcome)
            })
        })
        .await
    }
    .await;
    app.state::<vk_library::VkLibraryState>()
        .finish_action(&action_key);
    result
}

/// Removes a track from VK My Music after explicit user confirmation in the
/// UI. Only the VK membership is cleared: the KAY record/metadata, local
/// files, playlists and queue are preserved.
#[tauri::command]
async fn vk_collection_remove(
    app: tauri::AppHandle,
    track_ref: String,
    file_id: Option<String>,
) -> Result<vk_library_store::VkLibraryRemoveOutcome, String> {
    let requested = vk::VkTrackRef::parse(&track_ref).map_err(|error| error.to_string())?;
    let provider = vk_provider_from_state(&app)?;
    let action_key = format!("vk:{}:{}", requested.owner_id, requested.audio_id);
    app.state::<vk_library::VkLibraryState>()
        .begin_action(&action_key)?;
    let result: Result<vk_library_store::VkLibraryRemoveOutcome, String> = async {
        let document = load_vk_library_document(app.clone()).await?;
        let state = vk_library_store::collection_state(&document, requested, file_id.as_deref());
        if !state.in_my_music {
            return Ok(vk_library_store::VkLibraryRemoveOutcome {
                removed: false,
                already_absent: true,
                track_id: state.library_track_id,
                document,
            });
        }
        let Some(target_ref) =
            vk_library_store::resolve_delete_target_ref(&document, requested, file_id.as_deref())
        else {
            return Ok(vk_library_store::VkLibraryRemoveOutcome {
                removed: false,
                already_absent: true,
                track_id: state.library_track_id,
                document,
            });
        };
        provider
            .delete_from_library(&target_ref)
            .await
            .map_err(|error| error.to_string())?;
        let now = now_ms();
        run_blocking(app.clone(), move |app| {
            let state = app.state::<vk_library::VkLibraryState>();
            state.store.with_locked_dir(|dir| {
                let existing = vk_library_store::load(dir).map_err(|error| error.to_string())?;
                let outcome = vk_library_store::apply_removed_track(
                    &existing,
                    requested,
                    file_id.as_deref(),
                    now,
                );
                if outcome.removed {
                    vk_library_store::save(dir, &outcome.document)
                        .map_err(|error| error.to_string())?;
                }
                Ok(outcome)
            })
        })
        .await
    }
    .await;
    app.state::<vk_library::VkLibraryState>()
        .finish_action(&action_key);
    result
}

/// Read-only, batched enrichment of extended metadata for already imported
/// VK library records. Preserves stable ids, added_at, positions, source
/// links and membership; only outdated records are queried.
#[tauri::command]
async fn vk_library_enrich(
    app: tauri::AppHandle,
) -> Result<vk_library_store::VkEnrichOutcome, String> {
    let provider = vk_provider_from_state(&app)?;
    let action_key = "__vk_library_enrich__";
    app.state::<vk_library::VkLibraryState>()
        .begin_action(action_key)?;
    let result: Result<vk_library_store::VkEnrichOutcome, String> = async {
        let document = load_vk_library_document(app.clone()).await?;
        let needed = vk_library_store::tracks_needing_enrichment(&document);
        if needed.is_empty() {
            return Ok(vk_library_store::VkEnrichOutcome {
                updated: 0,
                missing: 0,
                remaining: 0,
                error: None,
                document,
            });
        }
        let mut fetched = Vec::new();
        let mut attempted = Vec::new();
        let mut error = None;
        for chunk in needed.chunks(100) {
            let audio_ids: Vec<i64> = chunk.iter().map(|track| track.audio_id).collect();
            match provider.library_items_by_audio_ids(&audio_ids).await {
                Ok(page) => {
                    attempted.extend_from_slice(chunk);
                    fetched.extend(page.tracks);
                }
                Err(fetch_error) => {
                    error = Some(fetch_error.to_string());
                    break;
                }
            }
        }
        let now = now_ms();
        let mut outcome = run_blocking(app.clone(), move |app| {
            let state = app.state::<vk_library::VkLibraryState>();
            state.store.with_locked_dir(|dir| {
                let existing = vk_library_store::load(dir).map_err(|error| error.to_string())?;
                let outcome = vk_library_store::apply_metadata_enrichment(
                    &existing, &fetched, &attempted, now,
                );
                vk_library_store::save(dir, &outcome.document)
                    .map_err(|error| error.to_string())?;
                Ok(outcome)
            })
        })
        .await?;
        outcome.error = error;
        Ok(outcome)
    }
    .await;
    app.state::<vk_library::VkLibraryState>()
        .finish_action(action_key);
    result
}

async fn load_vk_playlists_document(
    app: tauri::AppHandle,
) -> Result<vk_playlist_store::VkPlaylistsDocument, String> {
    run_blocking(app, |app| {
        let state = app.state::<vk_playlists::VkPlaylistState>();
        state
            .store
            .with_locked_dir(|dir| vk_playlist_store::load(dir).map_err(|error| error.to_string()))
    })
    .await
}

#[derive(Clone, serde::Serialize)]
struct VkPlaylistActionOutcome {
    document: vk_playlist_store::VkPlaylistsDocument,
    playlist_id: Option<String>,
    removed: bool,
    already_absent: bool,
    error: Option<String>,
}

#[tauri::command]
async fn vk_playlists_get(
    app: tauri::AppHandle,
) -> Result<vk_playlist_store::VkPlaylistsDocument, String> {
    load_vk_playlists_document(app).await
}

/// Read-only sync of the user's VK playlist list (metadata only; tracks are
/// loaded on demand per playlist).
#[tauri::command]
async fn vk_playlists_sync(
    app: tauri::AppHandle,
) -> Result<vk_playlist_store::VkPlaylistsSyncOutcome, String> {
    let provider = vk_provider_from_state(&app)?;
    app.state::<vk_playlists::VkPlaylistState>()
        .begin_op("sync_playlists")?;
    let result = async {
        let owner_id = provider
            .current_user_id()
            .await
            .map_err(|error| error.to_string())?;
        let cancel = std::sync::atomic::AtomicBool::new(false);
        let fetch = vk_playlists::fetch_all_playlists(&provider, owner_id, &cancel).await;
        let now = now_ms();
        run_blocking(app.clone(), move |app| {
            let state = app.state::<vk_playlists::VkPlaylistState>();
            state.store.with_locked_dir(|dir| {
                let existing = vk_playlist_store::load(dir).map_err(|error| error.to_string())?;
                let outcome = vk_playlist_store::merge_playlists(
                    &existing,
                    &fetch.items,
                    Some(owner_id),
                    fetch.complete,
                    fetch.cancelled,
                    fetch.error.as_deref(),
                    fetch.reported_total,
                    fetch.returned_count,
                    now,
                );
                vk_playlist_store::save(dir, &outcome.document)
                    .map_err(|error| error.to_string())?;
                Ok(outcome)
            })
        })
        .await
    }
    .await;
    app.state::<vk_playlists::VkPlaylistState>().finish_op();
    result
}

/// Read-only paginated sync of one VK playlist's ordered tracks.
#[tauri::command]
async fn vk_playlist_tracks_sync(
    app: tauri::AppHandle,
    owner_id: i64,
    playlist_id: i64,
) -> Result<vk_playlist_store::VkPlaylistTracksOutcome, String> {
    let provider = vk_provider_from_state(&app)?;
    app.state::<vk_playlists::VkPlaylistState>()
        .begin_op("playlist_tracks")?;
    let result = async {
        let cancel = std::sync::atomic::AtomicBool::new(false);
        let fetch =
            vk_playlists::fetch_playlist_tracks(&provider, owner_id, playlist_id, &cancel).await;
        let now = now_ms();
        run_blocking(app.clone(), move |app| {
            let state = app.state::<vk_playlists::VkPlaylistState>();
            state.store.with_locked_dir(|dir| {
                let existing = vk_playlist_store::load(dir).map_err(|error| error.to_string())?;
                let outcome = vk_playlist_store::apply_playlist_tracks(
                    &existing,
                    owner_id,
                    playlist_id,
                    &fetch.items,
                    fetch.complete,
                    fetch.error.as_deref(),
                    fetch.skipped,
                    now,
                )?;
                vk_playlist_store::save(dir, &outcome.document)
                    .map_err(|error| error.to_string())?;
                Ok(outcome)
            })
        })
        .await
    }
    .await;
    app.state::<vk_playlists::VkPlaylistState>().finish_op();
    result
}

#[tauri::command]
async fn vk_playlist_create(
    app: tauri::AppHandle,
    title: String,
    description: Option<String>,
) -> Result<VkPlaylistActionOutcome, String> {
    let title = title.trim().to_string();
    if title.is_empty() {
        return Err("Введите название плейлиста".to_string());
    }
    let provider = vk_provider_from_state(&app)?;
    app.state::<vk_playlists::VkPlaylistState>()
        .begin_op("create_playlist")?;
    let result = async {
        let owner_id = provider
            .current_user_id()
            .await
            .map_err(|error| error.to_string())?;
        let description = description
            .as_deref()
            .map(str::trim)
            .filter(|text| !text.is_empty());
        let info = provider
            .create_playlist(&title, description)
            .await
            .map_err(|error| error.to_string())?;
        let now = now_ms();
        run_blocking(app.clone(), move |app| {
            let state = app.state::<vk_playlists::VkPlaylistState>();
            state.store.with_locked_dir(|dir| {
                let existing = vk_playlist_store::load(dir).map_err(|error| error.to_string())?;
                let document = vk_playlist_store::apply_created_playlist(
                    &existing,
                    &info,
                    Some(owner_id),
                    now,
                );
                vk_playlist_store::save(dir, &document).map_err(|error| error.to_string())?;
                Ok(VkPlaylistActionOutcome {
                    document,
                    playlist_id: Some(format!("vk:{}:{}", info.owner_id, info.playlist_id)),
                    removed: false,
                    already_absent: false,
                    error: None,
                })
            })
        })
        .await
    }
    .await;
    app.state::<vk_playlists::VkPlaylistState>().finish_op();
    result
}

#[tauri::command]
async fn vk_playlist_update(
    app: tauri::AppHandle,
    owner_id: i64,
    playlist_id: i64,
    title: String,
    description: Option<String>,
) -> Result<VkPlaylistActionOutcome, String> {
    let title = title.trim().to_string();
    if title.is_empty() {
        return Err("Введите название плейлиста".to_string());
    }
    let provider = vk_provider_from_state(&app)?;
    app.state::<vk_playlists::VkPlaylistState>()
        .begin_op("update_playlist")?;
    let description = description
        .as_deref()
        .map(str::trim)
        .filter(|text| !text.is_empty())
        .map(str::to_string);
    let result = async {
        provider
            .edit_playlist(
                owner_id,
                playlist_id,
                &title,
                Some(description.as_deref().unwrap_or("")),
                None,
            )
            .await
            .map_err(|error| error.to_string())?;
        let now = now_ms();
        let description_for_store = description.clone();
        run_blocking(app.clone(), move |app| {
            let state = app.state::<vk_playlists::VkPlaylistState>();
            state.store.with_locked_dir(|dir| {
                let existing = vk_playlist_store::load(dir).map_err(|error| error.to_string())?;
                let document = vk_playlist_store::apply_playlist_meta(
                    &existing,
                    owner_id,
                    playlist_id,
                    &title,
                    description_for_store.as_deref(),
                    now,
                )?;
                vk_playlist_store::save(dir, &document).map_err(|error| error.to_string())?;
                Ok(VkPlaylistActionOutcome {
                    document,
                    playlist_id: Some(format!("vk:{owner_id}:{playlist_id}")),
                    removed: false,
                    already_absent: false,
                    error: None,
                })
            })
        })
        .await
    }
    .await;
    app.state::<vk_playlists::VkPlaylistState>().finish_op();
    result
}

#[tauri::command]
async fn vk_playlist_delete(
    app: tauri::AppHandle,
    owner_id: i64,
    playlist_id: i64,
) -> Result<VkPlaylistActionOutcome, String> {
    let provider = vk_provider_from_state(&app)?;
    app.state::<vk_playlists::VkPlaylistState>()
        .begin_op("delete_playlist")?;
    let result = async {
        provider
            .delete_playlist(owner_id, playlist_id)
            .await
            .map_err(|error| error.to_string())?;
        run_blocking(app.clone(), move |app| {
            let state = app.state::<vk_playlists::VkPlaylistState>();
            state.store.with_locked_dir(|dir| {
                let existing = vk_playlist_store::load(dir).map_err(|error| error.to_string())?;
                let document =
                    vk_playlist_store::apply_deleted_playlist(&existing, owner_id, playlist_id);
                vk_playlist_store::save(dir, &document).map_err(|error| error.to_string())?;
                Ok(VkPlaylistActionOutcome {
                    document,
                    playlist_id: None,
                    removed: true,
                    already_absent: false,
                    error: None,
                })
            })
        })
        .await
    }
    .await;
    app.state::<vk_playlists::VkPlaylistState>().finish_op();
    result
}

#[tauri::command]
async fn vk_playlist_add_track(
    app: tauri::AppHandle,
    owner_id: i64,
    playlist_id: i64,
    track_ref: String,
) -> Result<VkPlaylistActionOutcome, String> {
    let source_ref = vk::VkTrackRef::parse(&track_ref).map_err(|error| error.to_string())?;
    let provider = vk_provider_from_state(&app)?;
    app.state::<vk_playlists::VkPlaylistState>()
        .begin_op("add_playlist_track")?;
    let result = async {
        provider
            .add_to_playlist(owner_id, playlist_id, &[source_ref])
            .await
            .map_err(|error| error.to_string())?;
        let cancel = std::sync::atomic::AtomicBool::new(false);
        let fetch =
            vk_playlists::fetch_playlist_tracks(&provider, owner_id, playlist_id, &cancel).await;
        let now = now_ms();
        run_blocking(app.clone(), move |app| {
            let state = app.state::<vk_playlists::VkPlaylistState>();
            state.store.with_locked_dir(|dir| {
                let existing = vk_playlist_store::load(dir).map_err(|error| error.to_string())?;
                let outcome = vk_playlist_store::apply_playlist_tracks(
                    &existing,
                    owner_id,
                    playlist_id,
                    &fetch.items,
                    fetch.complete,
                    fetch.error.as_deref(),
                    fetch.skipped,
                    now,
                )?;
                if fetch.complete {
                    vk_playlist_store::save(dir, &outcome.document)
                        .map_err(|error| error.to_string())?;
                }
                Ok(VkPlaylistActionOutcome {
                    document: outcome.document,
                    playlist_id: Some(format!("vk:{owner_id}:{playlist_id}")),
                    removed: false,
                    already_absent: false,
                    error: fetch.error,
                })
            })
        })
        .await
    }
    .await;
    app.state::<vk_playlists::VkPlaylistState>().finish_op();
    result
}

fn action_audio_ids(items: &[crate::vk_library_store::VkImportTrack]) -> String {
    items
        .iter()
        .map(|item| item.track.track_ref.vk_audios_param())
        .collect::<Vec<_>>()
        .join(",")
}

#[tauri::command]
async fn vk_playlist_remove_track(
    app: tauri::AppHandle,
    owner_id: i64,
    playlist_id: i64,
    index: u32,
) -> Result<VkPlaylistActionOutcome, String> {
    let provider = vk_provider_from_state(&app)?;
    app.state::<vk_playlists::VkPlaylistState>()
        .begin_op("remove_playlist_track")?;
    let result = async {
        let document = load_vk_playlists_document(app.clone()).await?;
        let key = format!("vk:{owner_id}:{playlist_id}");
        let playlist = document
            .playlists
            .iter()
            .find(|playlist| playlist.id == key)
            .cloned()
            .ok_or_else(|| "VK playlist was not found".to_string())?;
        let cancel = std::sync::atomic::AtomicBool::new(false);
        let fetch =
            vk_playlists::fetch_playlist_tracks(&provider, owner_id, playlist_id, &cancel).await;
        if !fetch.complete {
            return Err(fetch
                .error
                .unwrap_or_else(|| "Не удалось загрузить треки плейлиста VK".to_string()));
        }
        let index = index as usize;
        if index >= fetch.items.len() {
            return Err("Трек плейлиста VK не найден".to_string());
        }
        let mut remaining = fetch.items.clone();
        remaining.remove(index);
        let audio_ids = action_audio_ids(&remaining);
        provider
            .edit_playlist(
                owner_id,
                playlist_id,
                &playlist.title,
                playlist.description.as_deref().or(Some("")),
                Some(audio_ids.as_str()),
            )
            .await
            .map_err(|error| error.to_string())?;
        let now = now_ms();
        let tracks: Vec<vk_playlist_store::VkPlaylistTrack> = remaining
            .iter()
            .map(|item| vk_playlist_store::playlist_track_from_vk(&item.track, item.position, &key))
            .collect();
        run_blocking(app.clone(), move |app| {
            let state = app.state::<vk_playlists::VkPlaylistState>();
            state.store.with_locked_dir(|dir| {
                let existing = vk_playlist_store::load(dir).map_err(|error| error.to_string())?;
                let document = vk_playlist_store::set_playlist_tracks(
                    &existing,
                    owner_id,
                    playlist_id,
                    tracks,
                    now,
                )?;
                vk_playlist_store::save(dir, &document).map_err(|error| error.to_string())?;
                Ok(VkPlaylistActionOutcome {
                    document,
                    playlist_id: Some(key),
                    removed: true,
                    already_absent: false,
                    error: None,
                })
            })
        })
        .await
    }
    .await;
    app.state::<vk_playlists::VkPlaylistState>().finish_op();
    result
}

#[tauri::command]
async fn vk_playlist_reorder_track(
    app: tauri::AppHandle,
    owner_id: i64,
    playlist_id: i64,
    from_index: u32,
    to_index: u32,
) -> Result<VkPlaylistActionOutcome, String> {
    let provider = vk_provider_from_state(&app)?;
    app.state::<vk_playlists::VkPlaylistState>()
        .begin_op("reorder_playlist_track")?;
    let result = async {
        let document = load_vk_playlists_document(app.clone()).await?;
        let key = format!("vk:{owner_id}:{playlist_id}");
        let playlist = document
            .playlists
            .iter()
            .find(|playlist| playlist.id == key)
            .cloned()
            .ok_or_else(|| "VK playlist was not found".to_string())?;
        let cancel = std::sync::atomic::AtomicBool::new(false);
        let fetch =
            vk_playlists::fetch_playlist_tracks(&provider, owner_id, playlist_id, &cancel).await;
        if !fetch.complete {
            return Err(fetch
                .error
                .unwrap_or_else(|| "Не удалось загрузить треки плейлиста VK".to_string()));
        }
        let from = from_index as usize;
        let to = to_index as usize;
        if from >= fetch.items.len() || to >= fetch.items.len() {
            return Err("Трек плейлиста VK не найден".to_string());
        }
        let mut reordered = fetch.items.clone();
        let moved = reordered.remove(from);
        reordered.insert(to, moved);
        let audio_ids = action_audio_ids(&reordered);
        provider
            .edit_playlist(
                owner_id,
                playlist_id,
                &playlist.title,
                playlist.description.as_deref().or(Some("")),
                Some(audio_ids.as_str()),
            )
            .await
            .map_err(|error| error.to_string())?;
        let now = now_ms();
        let tracks: Vec<vk_playlist_store::VkPlaylistTrack> = reordered
            .iter()
            .map(|item| vk_playlist_store::playlist_track_from_vk(&item.track, item.position, &key))
            .collect();
        run_blocking(app.clone(), move |app| {
            let state = app.state::<vk_playlists::VkPlaylistState>();
            state.store.with_locked_dir(|dir| {
                let existing = vk_playlist_store::load(dir).map_err(|error| error.to_string())?;
                let document = vk_playlist_store::set_playlist_tracks(
                    &existing,
                    owner_id,
                    playlist_id,
                    tracks,
                    now,
                )?;
                vk_playlist_store::save(dir, &document).map_err(|error| error.to_string())?;
                Ok(VkPlaylistActionOutcome {
                    document,
                    playlist_id: Some(key),
                    removed: false,
                    already_absent: false,
                    error: None,
                })
            })
        })
        .await
    }
    .await;
    app.state::<vk_playlists::VkPlaylistState>().finish_op();
    result
}

/// Read-only VK search used by the minimal UI search panel. Never returns
/// audio URLs or secrets. Async on Tauri's existing runtime (no blocking HTTP).
#[tauri::command]
async fn vk_provider_search(
    app: tauri::AppHandle,
    query: String,
    offset: Option<u32>,
) -> Result<vk::VkSearchPage, String> {
    let provider = vk_provider_from_state(&app)?;
    provider
        .search(&query, offset.unwrap_or(0))
        .await
        .map_err(|error| error.to_string())
}

/// Resolves a fresh VK stream URI in Rust and loads it through the existing
/// PlaybackService/GStreamer pipeline. The load id is reserved synchronously
/// before resolution, so a newer load supersedes an in-flight resolve even if
/// the older HTTP resolve finishes later. The signed URL never reaches the
/// frontend; `track_ref` is the stable `vk:owner_id:audio_id` path.
#[tauri::command]
async fn load_vk_track(app: tauri::AppHandle, track_ref: String) -> Result<PlaybackStatus, String> {
    let load_id = app.state::<PlaybackService>().reserve_load_id();
    if app.state::<PlaybackService>().is_superseded(load_id) {
        return Err(format!("load {load_id} superseded"));
    }
    let provider = vk_provider_from_state(&app)?;
    let raw_ref = track_ref.strip_prefix("vk:").unwrap_or(&track_ref);
    let parsed_ref = vk::VkTrackRef::parse(raw_ref).map_err(|error| error.to_string())?;
    // Async resolve on the existing Tauri/Tokio runtime — no blocking HTTP.
    let resolved = provider
        .resolve_stream(&parsed_ref)
        .await
        .map_err(|error| error.to_string())?;
    if app.state::<PlaybackService>().is_superseded(load_id) {
        return Err(format!("load {load_id} superseded"));
    }
    let remote = vk::remote_uri_source_from_resolved(&resolved);
    let retry_provider = provider.clone();
    let retry: playback_service::RemoteRetryFn =
        std::sync::Arc::new(move |complete: playback_service::RemoteRetryComplete| {
            let retry_provider = retry_provider.clone();
            tauri::async_runtime::spawn(async move {
                let result = retry_provider
                    .resolve_stream(&parsed_ref)
                    .await
                    .map(|stream| vk::remote_uri_source_from_resolved(&stream))
                    .map_err(|error| error.to_string());
                complete(result);
            });
        });
    let status_app = app.clone();
    let result = run_blocking(app, move |app| {
        with_source_gate(&app, |app| {
            app.state::<demo_audio::DemoAudioController>().stop_all();
            app.state::<PlaybackService>()
                .load_remote_with_id(load_id, remote, Some(retry))
        })
    })
    .await;
    match result {
        Ok(status) => Ok(status),
        Err(error) => {
            let status = status_app.state::<PlaybackService>().status();
            if status.load_id == load_id && status.error.is_some() {
                Ok(status)
            } else {
                Err(error)
            }
        }
    }
}

/// Resolves a fresh SoundCloud stream URI in Rust and loads it through the
/// existing PlaybackService/GStreamer pipeline. The signed URL never reaches
/// the frontend; `sc:<id>` is the stable playback identity.
#[tauri::command]
async fn load_soundcloud_track(
    app: tauri::AppHandle,
    track_ref: String,
) -> Result<PlaybackStatus, String> {
    let load_id = app.state::<PlaybackService>().reserve_load_id();
    if app.state::<PlaybackService>().is_superseded(load_id) {
        return Err(format!("load {load_id} superseded"));
    }
    let provider = soundcloud_provider_from_state(&app)?;
    let parsed = soundcloud::SoundCloudTrackRef::parse(&track_ref)
        .map_err(|error| error.to_string())?;
    let resolved = provider
        .resolve_stream(&parsed.id)
        .await
        .map_err(|error| error.to_string())?;
    if app.state::<PlaybackService>().is_superseded(load_id) {
        return Err(format!("load {load_id} superseded"));
    }
    let remote = playback_source::RemoteUriSource::new(
        resolved.uri.clone(),
        "soundcloud",
        parsed.id.clone(),
        parsed.display_path(),
    );
    let retry_provider = provider.clone();
    let retry_ref = parsed.id.clone();
    let retry: playback_service::RemoteRetryFn =
        std::sync::Arc::new(move |complete: playback_service::RemoteRetryComplete| {
            let retry_provider = retry_provider.clone();
            let retry_ref = retry_ref.clone();
            tauri::async_runtime::spawn(async move {
                let result = retry_provider
                    .resolve_stream(&retry_ref)
                    .await
                    .map(|stream| {
                        playback_source::RemoteUriSource::new(
                            stream.uri.clone(),
                            "soundcloud",
                            stream.track_id.clone(),
                            format!("sc:{}", stream.track_id),
                        )
                    })
                    .map_err(|error| error.to_string());
                complete(result);
            });
        });
    let status_app = app.clone();
    let result = run_blocking(app, move |app| {
        with_source_gate(&app, |app| {
            app.state::<demo_audio::DemoAudioController>().stop_all();
            app.state::<PlaybackService>()
                .load_remote_with_id(load_id, remote, Some(retry))
        })
    })
    .await;
    match result {
        Ok(status) => Ok(status),
        Err(error) => {
            let status = status_app.state::<PlaybackService>().status();
            if status.load_id == load_id && status.error.is_some() {
                Ok(status)
            } else {
                Err(error)
            }
        }
    }
}

fn soundcloud_provider_from_state(
    app: &tauri::AppHandle,
) -> Result<std::sync::Arc<soundcloud::SoundCloudProvider>, String> {
    app.try_state::<std::sync::Arc<soundcloud::SoundCloudProvider>>()
        .map(|state| state.inner().clone())
        .ok_or_else(|| "SoundCloud provider is unavailable".to_string())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    diagnostics::init();
    gstreamer_runtime::configure();
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .manage(demo_audio::DemoAudioController::default())
        .manage(SourceGate::default())
        .manage(vk_web02::VkWeb02State::default())
        .setup(|app| {
            let frame_app = app.handle().clone();
            let status_app = app.handle().clone();
            let service = PlaybackService::spawn(
                Box::new(move |source, load_id, track_path| {
                    GstPipeline::new_with_source_identified(
                        source,
                        AudioSinkKind::Real,
                        Box::new(TauriEventSink::new(frame_app.clone())),
                        load_id,
                        Some(track_path),
                    )
                }),
                Box::new(move |status| {
                    let _ = status_app.emit(AUDIO_STATUS_EVENT, status);
                    #[cfg(target_os = "linux")]
                    mpris::notify_playback_status(&status_app, status);
                    #[cfg(target_os = "windows")]
                    smtc::notify_playback_status(&status_app, status);
                }),
            );
            app.manage(service);
            let data_dir = app
                .path()
                .app_data_dir()
                .map_err(|error| format!("app data dir unavailable: {error}"))?;
            app.manage(library_store::LibraryStore::new(data_dir.clone()));
            app.manage(playlists_store::PlaylistsStore::new(data_dir.clone()));
            app.manage(vk_library::VkLibraryState::new(data_dir.clone()));
            app.manage(vk_playlists::VkPlaylistState::new(data_dir.clone()));
            let artwork_state =
                vk_artwork::VkArtworkState::new(data_dir.clone(), data_dir.join("artwork"))
                    .map_err(std::io::Error::other)?;
            app.manage(artwork_state);
            let vk_provider = std::sync::Arc::new(
                vk::VkProvider::from_keyring()
                    .map_err(|error| std::io::Error::other(error.to_string()))?,
            );
            app.manage(vk_provider);
            let soundcloud_http = soundcloud::build_http_client()
                .map_err(|error| std::io::Error::other(error.to_string()))?;
            let soundcloud_oauth = std::sync::Arc::new(
                soundcloud::SoundCloudOAuthClient::with_default_limiter(std::sync::Arc::new(
                    soundcloud::ReqwestTransport::new(soundcloud_http),
                )),
            );
            let soundcloud_session = std::sync::Arc::new(
                soundcloud::SoundCloudSessionManager::from_secret_service_with_refresher(
                    soundcloud_oauth.clone(),
                ),
            );
            let soundcloud_web_session = std::sync::Arc::new(
                soundcloud::WebSession::new()
                    .map_err(|error| std::io::Error::other(error.to_string()))?,
            );
            let soundcloud_provider = std::sync::Arc::new(
                soundcloud::SoundCloudProvider::from_web_session(soundcloud_web_session.clone())
                    .map_err(|error| std::io::Error::other(error.to_string()))?,
            );
            app.manage(soundcloud_provider);
            app.manage(soundcloud::commands::SoundCloudWebAuthState::new(
                soundcloud_web_session,
            ));
            app.manage(soundcloud::commands::SoundCloudOAuthState::new_with_client(
                soundcloud_session,
                soundcloud_oauth,
            ));
            app.manage(
                soundcloud_artwork::SoundCloudArtworkState::new(
                    data_dir.clone(),
                    data_dir.join("artwork"),
                )
                .map_err(std::io::Error::other)?,
            );
            #[cfg(target_os = "linux")]
            mpris::start(app.handle().clone());
            #[cfg(target_os = "windows")]
            smtc::start(app.handle().clone());
            vk_web02::maybe_autostart(app.handle().clone());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            greet,
            start_demo_audio_live,
            demo_audio::stop_demo_audio,
            demo_audio::demo_audio_status,
            load_track,
            pause_track,
            resume_track,
            seek_track,
            set_volume,
            stop_track,
            track_status,
            visual_stream_diag,
            pick_music_folders,
            library_get,
            library_set_track_duration,
            library_scan_folder,
            library_remove_folder,
            library_import_folder,
            library_rescan,
            library_reread_metadata,
            playlists_get,
            playlists_set,
            playlists_reset_corrupted,
            artwork_file_path,
            vk_provider_search,
            load_vk_track,
            soundcloud::commands::soundcloud_provider_status,
            soundcloud::commands::soundcloud_provider_search,
            soundcloud::commands::soundcloud_auth_status,
            soundcloud::commands::soundcloud_auth_start,
            soundcloud::commands::soundcloud_auth_cancel,
            soundcloud::commands::soundcloud_disconnect,
            soundcloud::commands::soundcloud_web_connect,
            soundcloud::commands::soundcloud_web_cancel,
            soundcloud::commands::soundcloud_library_page,
            soundcloud::commands::soundcloud_playlist_get,
            soundcloud::commands::soundcloud_track_like,
            soundcloud::commands::soundcloud_follow,
            soundcloud::commands::soundcloud_playlist_delete,
            load_soundcloud_track,
            soundcloud_artwork::soundcloud_artwork_ensure,
            #[cfg(target_os = "linux")]
            mpris::system_media_update_metadata,
            #[cfg(target_os = "linux")]
            mpris::mpris_update_metadata,
            #[cfg(target_os = "windows")]
            smtc::system_media_update_metadata,
            vk_web02::vk_web02_open_auth,
            vk_web02::vk_web02_cancel_auth,
            vk_web02::vk_web02_complete_auth,
            vk_web02::vk_web02_refresh,
            vk_web02::vk_web02_test_requests,
            vk_web02::vk_web02_disconnect,
            vk_web02::vk_web02_status,
            vk_web02::vk_web02_diag,
            vk_library_get,
            vk_library_import,
            vk_library_cancel,
            vk_collection_state,
            vk_collection_add,
            vk_collection_remove,
            vk_library_enrich,
            vk_artwork::vk_artwork_ensure,
            vk_playlists_get,
            vk_playlists_sync,
            vk_playlist_tracks_sync,
            vk_playlist_create,
            vk_playlist_update,
            vk_playlist_delete,
            vk_playlist_add_track,
            vk_playlist_remove_track,
            vk_playlist_reorder_track,
        ])
        .on_window_event(|window, event| {
            // Only the main KAY window owns playback. Closing the temporary
            // VK auth window must never stop the user's current track.
            if window.label() != "main" {
                return;
            }
            if matches!(
                event,
                tauri::WindowEvent::CloseRequested { .. } | tauri::WindowEvent::Destroyed
            ) {
                window.state::<vk_library::VkLibraryState>().cancel_active();
                window.state::<demo_audio::DemoAudioController>().stop_all();
                window.state::<PlaybackService>().shutdown();
                #[cfg(target_os = "linux")]
                mpris::shutdown(&window.app_handle());
                #[cfg(target_os = "windows")]
                smtc::shutdown(&window.app_handle());
            }
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
