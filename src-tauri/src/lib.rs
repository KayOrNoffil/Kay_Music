pub mod audio_frame;
pub mod audio_pipeline;
pub mod audio_ring;
pub mod audio_tap;
pub mod block_assembler;
pub mod demo_audio;
pub mod dsp;
pub mod emitter;
pub mod gst_pipeline;
pub mod gst_tap;
pub mod library_scan;
pub mod library_store;
pub mod metadata_reader;
pub mod playlists_store;
pub mod playback_service;

use std::sync::Mutex;

use audio_frame::{AUDIO_STATUS_EVENT, PlaybackStatus};
use emitter::TauriEventSink;
use gst_pipeline::{AudioSinkKind, GstPipeline};
use library_store::LibraryDocument;
use playlists_store::PlaylistsDocument;
use playback_service::PlaybackService;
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
fn playlists_get(app: tauri::AppHandle) -> Result<PlaylistsLoadResponse, String> {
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
}

/// Persists the playlists document sent by the frontend (atomic write).
/// Refuses to overwrite a corrupted/unreadable file: explicit recovery is
/// required so raw bytes remain recoverable.
#[tauri::command]
fn playlists_set(app: tauri::AppHandle, document: PlaylistsDocument) -> Result<(), String> {
    if document.schema_version != playlists_store::PLAYLISTS_SCHEMA_VERSION {
        return Err(format!(
            "unsupported playlists schema version {}",
            document.schema_version
        ));
    }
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
}

/// Explicit recovery path: verify a raw backup of the existing file, then
/// atomically write a fresh empty document. Never runs automatically.
#[tauri::command]
fn playlists_reset_corrupted(app: tauri::AppHandle) -> Result<PlaylistsRecoveryOutcome, String> {
    let store = app.state::<playlists_store::PlaylistsStore>();
    store.with_locked_dir(|dir| {
        let backup = playlists_store::backup_corrupted(dir)
            .map_err(|error| error.to_string())?;
        let document = playlists_store::empty_document();
        playlists_store::save(dir, &document).map_err(|error| error.to_string())?;
        Ok(PlaylistsRecoveryOutcome {
            backup_path: backup.map(|path| path.to_string_lossy().to_string()),
            document,
        })
    })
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
fn library_get(app: tauri::AppHandle) -> Result<LibraryDocument, String> {
    with_library_lock(&app, || {
        let dir = app
            .path()
            .app_data_dir()
            .map_err(|error| format!("app data dir unavailable: {error}"))?;
        library_store::load(&dir)
            .map(|document| library_store::with_folders_from_tracks(&document))
            .map_err(|error| error.to_string())
    })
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
    let issues = metadata_reader::read_tags_for_files(&mut files, cache_dir, 8 * 1024 * 1024, |_| {});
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
    Ok(library_scan::scan_folder_with_progress(&path, move |files, dirs| {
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
    }))
}

fn persist_document(
    app: &tauri::AppHandle,
    document: &LibraryDocument,
) -> Result<(), String> {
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
            let outcome = metadata_reader::read_file_tags(
                std::path::Path::new(path),
                8 * 1024 * 1024,
            );
            match outcome {
                Ok(result) => {
                    if let Some(track) = document.tracks.iter_mut().find(|t| &t.path == path) {
                        if let Err(error) = library_store::apply_reread_outcome(
                            track,
                            Ok(result),
                            &cache_dir,
                        ) {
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
        let mut outcome = enrich_with_metadata(
            scan_with_events(&app, &folder)?,
            &artwork_cache_dir(&app)?,
        );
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

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .manage(demo_audio::DemoAudioController::default())
        .manage(SourceGate::default())
        .setup(|app| {
            let frame_app = app.handle().clone();
            let status_app = app.handle().clone();
            let service = PlaybackService::spawn(
                Box::new(move |path, load_id, track_path| {
                    GstPipeline::new_with_sink_identified(
                        path,
                        AudioSinkKind::Real,
                        Box::new(TauriEventSink::new(frame_app.clone())),
                        load_id,
                        Some(track_path),
                    )
                }),
                Box::new(move |status| {
                    let _ = status_app.emit(AUDIO_STATUS_EVENT, status);
                }),
            );
            app.manage(service);
            let data_dir = app
                .path()
                .app_data_dir()
                .map_err(|error| format!("app data dir unavailable: {error}"))?;
            app.manage(library_store::LibraryStore::new(data_dir.clone()));
            app.manage(playlists_store::PlaylistsStore::new(data_dir));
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
        ])
        .on_window_event(|window, event| {
            if matches!(
                event,
                tauri::WindowEvent::CloseRequested { .. } | tauri::WindowEvent::Destroyed
            ) {
                window.state::<demo_audio::DemoAudioController>().stop_all();
                window.state::<PlaybackService>().shutdown();
            }
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
