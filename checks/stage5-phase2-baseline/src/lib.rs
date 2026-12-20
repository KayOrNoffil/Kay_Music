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

use std::path::PathBuf;
use std::sync::Mutex;

use audio_frame::{AudioFrameSource, PlaybackStatus};
use gst_pipeline::GstPipeline;
use tauri::Manager;

/// Holds the single active real-audio pipeline for the app.
#[derive(Default)]
pub struct PlaybackState(Mutex<Option<GstPipeline>>);

impl PlaybackState {
    fn stop(&self) {
        if let Ok(mut guard) = self.0.lock()
            && let Some(mut pipeline) = guard.take()
        {
            let _ = pipeline.stop();
        }
    }
}

fn live_status(pipeline: &GstPipeline) -> PlaybackStatus {
    PlaybackStatus {
        running: pipeline.is_playing(),
        source: AudioFrameSource::Live,
        target_fps: 30,
        emitted_frames: pipeline.emitted_frames(),
        error: pipeline.fatal_error(),
        position_ms: pipeline.get_position().map(|ns| ns / 1_000_000),
        duration_ms: pipeline.get_duration().map(|ns| ns / 1_000_000),
        volume: None,
    }
}

#[tauri::command]
fn greet(name: &str) -> String {
    format!("Hello, {name}! You've been greeted from Rust!")
}

/// Builds a GStreamer pipeline for `uri`, starts playback, and returns
/// immediately. Emitted AudioFrames are logged in Phase 1 (no frontend
/// integration yet).
#[tauri::command]
async fn load_track(app: tauri::AppHandle, uri: String) -> Result<PlaybackStatus, String> {
    let state = app.state::<PlaybackState>();

    if let Ok(mut guard) = state.0.lock()
        && let Some(mut previous) = guard.take()
    {
        let _ = previous.stop();
    }

    let path = PathBuf::from(&uri);
    let mut pipeline = GstPipeline::new(&path)?;
    pipeline.play()?;

    let mut guard = state
        .0
        .lock()
        .map_err(|_| "playback state poisoned".to_string())?;
    *guard = Some(pipeline);
    Ok(live_status(guard.as_ref().expect("pipeline just stored")))
}

/// Stops and releases the active pipeline.
#[tauri::command]
async fn stop_track(app: tauri::AppHandle) -> Result<PlaybackStatus, String> {
    let state = app.state::<PlaybackState>();
    let mut guard = state
        .0
        .lock()
        .map_err(|_| "playback state poisoned".to_string())?;

    if let Some(mut pipeline) = guard.take() {
        let emitted_frames = pipeline.emitted_frames();
        let error = pipeline.fatal_error();
        let _ = pipeline.stop();
        Ok(PlaybackStatus {
            running: false,
            source: AudioFrameSource::Live,
            target_fps: 30,
            emitted_frames,
            error,
            position_ms: None,
            duration_ms: None,
            volume: None,
        })
    } else {
        Ok(PlaybackStatus::stopped(
            Some("no active track".to_string()),
            0,
            AudioFrameSource::Live,
        ))
    }
}

/// Returns a snapshot of the active pipeline state.
#[tauri::command]
async fn track_status(app: tauri::AppHandle) -> Result<PlaybackStatus, String> {
    let state = app.state::<PlaybackState>();
    let guard = state
        .0
        .lock()
        .map_err(|_| "playback state poisoned".to_string())?;

    if let Some(pipeline) = guard.as_ref() {
        Ok(live_status(pipeline))
    } else {
        Ok(PlaybackStatus::stopped(None, 0, AudioFrameSource::Live))
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .manage(demo_audio::DemoAudioController::default())
        .manage(PlaybackState::default())
        .invoke_handler(tauri::generate_handler![
            greet,
            demo_audio::start_demo_audio,
            demo_audio::stop_demo_audio,
            demo_audio::demo_audio_status,
            load_track,
            stop_track,
            track_status,
        ])
        .on_window_event(|window, event| {
            if matches!(
                event,
                tauri::WindowEvent::CloseRequested { .. } | tauri::WindowEvent::Destroyed
            ) {
                window.state::<demo_audio::DemoAudioController>().stop_all();
                window.state::<PlaybackState>().stop();
            }
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
