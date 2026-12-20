use std::fmt;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, State};

pub const AUDIO_FRAME_EVENT: &str = "audio-frame";
pub const AUDIO_STATUS_EVENT: &str = "audio-status";
pub const DEMO_TARGET_FPS: u32 = 30;

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum AudioFrameSource {
    Demo,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AudioFrame {
    pub sequence: u64,
    pub timestamp_ms: u64,
    pub rms: f32,
    pub peak: f32,
    pub low: f32,
    pub mid: f32,
    pub high: f32,
    pub source: AudioFrameSource,
    /// DEMO frames never belong to a LIVE load; always 0.
    pub load_id: u64,
}

#[derive(Debug, Clone, Copy, Eq, PartialEq)]
pub enum AudioFrameError {
    NonFinite(&'static str),
    OutOfRange(&'static str),
}

impl fmt::Display for AudioFrameError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::NonFinite(field) => write!(formatter, "{field} must be finite"),
            Self::OutOfRange(field) => write!(formatter, "{field} must be within 0.0..=1.0"),
        }
    }
}

impl std::error::Error for AudioFrameError {}

impl AudioFrame {
    pub fn validate(&self) -> Result<(), AudioFrameError> {
        for (field, value) in [
            ("rms", self.rms),
            ("peak", self.peak),
            ("low", self.low),
            ("mid", self.mid),
            ("high", self.high),
        ] {
            if !value.is_finite() {
                return Err(AudioFrameError::NonFinite(field));
            }
            if !(0.0..=1.0).contains(&value) {
                return Err(AudioFrameError::OutOfRange(field));
            }
        }
        Ok(())
    }
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DemoStatus {
    pub running: bool,
    pub source: AudioFrameSource,
    pub target_fps: u32,
    pub emitted_frames: u64,
    pub error: Option<String>,
}

impl DemoStatus {
    fn stopped(error: Option<String>, emitted_frames: u64) -> Self {
        Self {
            running: false,
            source: AudioFrameSource::Demo,
            target_fps: DEMO_TARGET_FPS,
            emitted_frames,
            error,
        }
    }
}

#[derive(Debug, Clone)]
pub struct DemoFrameClock {
    interval_seconds: f64,
    next_tick_seconds: f64,
}

impl DemoFrameClock {
    pub fn new(fps: u32) -> Result<Self, String> {
        if fps == 0 || fps > 240 {
            return Err("demo fps must be within 1..=240".to_string());
        }
        Ok(Self {
            interval_seconds: 1.0 / f64::from(fps),
            next_tick_seconds: 0.0,
        })
    }

    pub fn interval_seconds(&self) -> f64 {
        self.interval_seconds
    }

    pub fn next_tick_seconds(&self) -> f64 {
        self.next_tick_seconds
    }

    pub fn advance_to(&mut self, now_seconds: f64) -> u64 {
        if !now_seconds.is_finite() || now_seconds < self.next_tick_seconds {
            return 0;
        }

        let elapsed_intervals =
            ((now_seconds - self.next_tick_seconds) / self.interval_seconds).floor();
        let due = elapsed_intervals as u64 + 1;
        self.next_tick_seconds += due as f64 * self.interval_seconds;
        due
    }
}

pub fn demo_frame(sequence: u64, elapsed_seconds: f64) -> AudioFrame {
    let elapsed = if elapsed_seconds.is_finite() && elapsed_seconds >= 0.0 {
        elapsed_seconds
    } else {
        0.0
    };

    let beat_phase = (elapsed * 1.8).fract();
    let beat = (-beat_phase * 6.0).exp();
    let swell = 0.5 + 0.5 * (elapsed * 0.65).sin();
    let shimmer = 0.5 + 0.5 * (elapsed * 3.4 + 1.7).sin();

    let rms = (0.16 + 0.14 * swell + 0.18 * beat + 0.03 * shimmer).clamp(0.0, 1.0);
    let peak = (rms + 0.12 + 0.09 * (elapsed * 1.27).sin().abs() + 0.05 * beat).clamp(0.0, 1.0);
    let low = (0.20 + 0.42 * beat + 0.10 * swell).clamp(0.0, 1.0);
    let mid = (0.18 + 0.20 * (elapsed * 0.9 + 1.1).sin().abs() + 0.12 * beat).clamp(0.0, 1.0);
    let high = (0.10 + 0.12 * shimmer + 0.06 * (elapsed * 5.3).sin().abs()).clamp(0.0, 1.0);

    AudioFrame {
        sequence,
        timestamp_ms: (elapsed * 1000.0).round() as u64,
        rms: rms as f32,
        peak: peak as f32,
        low: low as f32,
        mid: mid as f32,
        high: high as f32,
        source: AudioFrameSource::Demo,
        load_id: 0,
    }
}

struct DemoHandle {
    client_id: String,
    stop: Arc<AtomicBool>,
    running: Arc<AtomicBool>,
    emitted: Arc<AtomicU64>,
    last_error: Arc<Mutex<Option<String>>>,
    join: JoinHandle<()>,
}

impl DemoHandle {
    fn status(&self) -> DemoStatus {
        let error = self.last_error.lock().ok().and_then(|guard| guard.clone());
        DemoStatus {
            running: self.running.load(Ordering::Acquire),
            source: AudioFrameSource::Demo,
            target_fps: DEMO_TARGET_FPS,
            emitted_frames: self.emitted.load(Ordering::Relaxed),
            error,
        }
    }

    fn stop_and_join(self) -> DemoStatus {
        let Self {
            stop,
            running,
            emitted,
            last_error,
            join,
            ..
        } = self;
        stop.store(true, Ordering::Release);
        let _ = join.join();
        running.store(false, Ordering::Release);
        let error = last_error.lock().ok().and_then(|guard| guard.clone());
        DemoStatus::stopped(error, emitted.load(Ordering::Relaxed))
    }
}

#[derive(Default)]
pub struct DemoAudioController {
    handle: Mutex<Option<DemoHandle>>,
}

impl DemoAudioController {
    pub fn start(&self, app: AppHandle, client_id: String) -> Result<DemoStatus, String> {
        if client_id.trim().is_empty() {
            return Err("client id must not be empty".to_string());
        }

        let mut guard = self
            .handle
            .lock()
            .map_err(|_| "demo audio state mutex is poisoned".to_string())?;

        if let Some(handle) = guard.as_ref()
            && handle.client_id == client_id
            && handle.running.load(Ordering::Acquire)
        {
            return Ok(handle.status());
        }

        if let Some(handle) = guard.take() {
            handle.stop_and_join();
        }

        let stop = Arc::new(AtomicBool::new(false));
        let running = Arc::new(AtomicBool::new(true));
        let emitted = Arc::new(AtomicU64::new(0));
        let last_error = Arc::new(Mutex::new(None));

        let thread_app = app.clone();
        let thread_stop = Arc::clone(&stop);
        let thread_running = Arc::clone(&running);
        let thread_emitted = Arc::clone(&emitted);
        let thread_error = Arc::clone(&last_error);

        let join = thread::Builder::new()
            .name("kay-demo-audio".to_string())
            .spawn(move || {
                run_demo_loop(
                    thread_app,
                    thread_stop,
                    thread_running,
                    thread_emitted,
                    thread_error,
                );
            })
            .map_err(|error| format!("failed to spawn demo audio thread: {error}"))?;

        let handle = DemoHandle {
            client_id,
            stop,
            running,
            emitted,
            last_error,
            join,
        };
        let status = handle.status();
        *guard = Some(handle);
        Ok(status)
    }

    pub fn stop(&self, client_id: &str) -> DemoStatus {
        let Ok(mut guard) = self.handle.lock() else {
            return DemoStatus::stopped(Some("demo audio state mutex is poisoned".to_string()), 0);
        };

        if let Some(handle) = guard.as_ref()
            && handle.client_id != client_id
        {
            return handle.status();
        }

        match guard.take() {
            Some(handle) => handle.stop_and_join(),
            None => DemoStatus::stopped(None, 0),
        }
    }

    pub fn status(&self) -> DemoStatus {
        let Ok(guard) = self.handle.lock() else {
            return DemoStatus::stopped(Some("demo audio state mutex is poisoned".to_string()), 0);
        };

        match guard.as_ref() {
            Some(handle) => handle.status(),
            None => DemoStatus::stopped(None, 0),
        }
    }

    pub fn stop_all(&self) {
        let Ok(mut guard) = self.handle.lock() else {
            return;
        };
        if let Some(handle) = guard.take() {
            handle.stop_and_join();
        }
    }
}

fn run_demo_loop(
    app: AppHandle,
    stop: Arc<AtomicBool>,
    running: Arc<AtomicBool>,
    emitted: Arc<AtomicU64>,
    last_error: Arc<Mutex<Option<String>>>,
) {
    run_demo_loop_with(
        stop,
        Arc::clone(&running),
        Arc::clone(&emitted),
        Arc::clone(&last_error),
        |frame| {
            app.emit(AUDIO_FRAME_EVENT, frame)
                .map_err(|error| format!("failed to emit audio frame: {error}"))
        },
    );

    let status = DemoStatus {
        running: false,
        source: AudioFrameSource::Demo,
        target_fps: DEMO_TARGET_FPS,
        emitted_frames: emitted.load(Ordering::Relaxed),
        error: last_error.lock().ok().and_then(|guard| guard.clone()),
    };
    let _ = app.emit(AUDIO_STATUS_EVENT, &status);
}

fn run_demo_loop_with<F>(
    stop: Arc<AtomicBool>,
    running: Arc<AtomicBool>,
    emitted: Arc<AtomicU64>,
    last_error: Arc<Mutex<Option<String>>>,
    mut emit: F,
) where
    F: FnMut(&AudioFrame) -> Result<(), String>,
{
    let mut clock = match DemoFrameClock::new(DEMO_TARGET_FPS) {
        Ok(clock) => clock,
        Err(error) => {
            record_error(&last_error, error);
            running.store(false, Ordering::Release);
            return;
        }
    };

    let started_at = Instant::now();
    let mut sequence = 0_u64;

    while !stop.load(Ordering::Acquire) {
        let elapsed = started_at.elapsed().as_secs_f64();
        let due = clock.advance_to(elapsed);

        if due == 0 {
            let wait =
                (clock.next_tick_seconds() - started_at.elapsed().as_secs_f64()).clamp(0.0, 0.05);
            if wait > 0.0 {
                thread::sleep(Duration::from_secs_f64(wait));
            } else {
                thread::yield_now();
            }
            continue;
        }

        sequence = sequence.saturating_add(due.saturating_sub(1));
        let frame = demo_frame(sequence, elapsed);

        if let Err(error) = frame.validate() {
            record_error(&last_error, error.to_string());
            break;
        }

        if let Err(error) = emit(&frame) {
            record_error(&last_error, error);
            break;
        }

        emitted.fetch_add(1, Ordering::Relaxed);
        sequence = sequence.saturating_add(1);
    }

    running.store(false, Ordering::Release);
}

fn record_error(last_error: &Mutex<Option<String>>, error: String) {
    if let Ok(mut guard) = last_error.lock() {
        *guard = Some(error);
    }
}

#[tauri::command]
pub fn start_demo_audio(
    app: AppHandle,
    state: State<'_, DemoAudioController>,
    client_id: String,
) -> Result<DemoStatus, String> {
    let status = state.start(app.clone(), client_id)?;
    let _ = app.emit(AUDIO_STATUS_EVENT, &status);
    Ok(status)
}

#[tauri::command]
pub fn stop_demo_audio(
    app: AppHandle,
    state: State<'_, DemoAudioController>,
    client_id: String,
) -> DemoStatus {
    let status = state.stop(&client_id);
    let _ = app.emit(AUDIO_STATUS_EVENT, &status);
    status
}

#[tauri::command]
pub fn demo_audio_status(state: State<'_, DemoAudioController>) -> DemoStatus {
    state.status()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicU64;

    #[test]
    fn audio_frame_serializes_with_camel_case_contract() {
        let frame = demo_frame(7, 1.25);
        let value = serde_json::to_value(frame).expect("frame serializes");

        assert_eq!(value["sequence"], 7);
        assert_eq!(value["timestampMs"], 1250);
        assert_eq!(value["source"], "DEMO");
        assert_eq!(value["loadId"], 0);
        assert!(value.get("rms").is_some());
        assert!(value.get("peak").is_some());
        assert!(value.get("timestamp_ms").is_none());
    }

    #[test]
    fn audio_frame_validation_rejects_non_finite_values() {
        let mut frame = demo_frame(0, 0.0);
        frame.rms = f32::NAN;
        assert_eq!(frame.validate(), Err(AudioFrameError::NonFinite("rms")));

        frame = demo_frame(0, 0.0);
        frame.peak = f32::INFINITY;
        assert_eq!(frame.validate(), Err(AudioFrameError::NonFinite("peak")));
    }

    #[test]
    fn audio_frame_validation_rejects_out_of_range_values() {
        let mut frame = demo_frame(0, 0.0);
        frame.low = -0.01;
        assert_eq!(frame.validate(), Err(AudioFrameError::OutOfRange("low")));

        frame = demo_frame(0, 0.0);
        frame.high = 1.01;
        assert_eq!(frame.validate(), Err(AudioFrameError::OutOfRange("high")));
    }

    #[test]
    fn demo_frames_are_finite_and_normalized() {
        for index in 0..2_000_u64 {
            let frame = demo_frame(index, f64::from(index as u32) / f64::from(DEMO_TARGET_FPS));
            assert!(frame.validate().is_ok(), "frame {index} is invalid");
            assert!(frame.peak >= frame.rms);
            assert_eq!(frame.source, AudioFrameSource::Demo);
        }
    }

    #[test]
    fn demo_clock_limits_events_and_skips_late_bursts() {
        let mut clock = DemoFrameClock::new(30).expect("valid clock");
        assert_eq!(clock.advance_to(0.0), 1);
        assert_eq!(clock.advance_to(0.0), 0);
        assert_eq!(clock.advance_to(1.0), 30);
        assert_eq!(clock.advance_to(1.0), 0);
        assert!((clock.interval_seconds() - 1.0 / 30.0).abs() < f64::EPSILON);
    }

    #[test]
    fn demo_clock_rejects_invalid_fps() {
        assert!(DemoFrameClock::new(0).is_err());
        assert!(DemoFrameClock::new(241).is_err());
    }

    #[test]
    fn demo_loop_stops_immediately_when_stop_is_set() {
        let stop = Arc::new(AtomicBool::new(true));
        let running = Arc::new(AtomicBool::new(true));
        let emitted = Arc::new(AtomicU64::new(0));
        let error = Arc::new(Mutex::new(None));

        run_demo_loop_with(
            stop,
            Arc::clone(&running),
            Arc::clone(&emitted),
            error,
            |_| Ok(()),
        );

        assert!(!running.load(Ordering::Acquire));
        assert_eq!(emitted.load(Ordering::Relaxed), 0);
    }

    #[test]
    fn demo_loop_records_emitter_errors_and_stops() {
        let stop = Arc::new(AtomicBool::new(false));
        let running = Arc::new(AtomicBool::new(true));
        let emitted = Arc::new(AtomicU64::new(0));
        let error = Arc::new(Mutex::new(None));

        run_demo_loop_with(
            stop,
            Arc::clone(&running),
            Arc::clone(&emitted),
            Arc::clone(&error),
            |_| Err("synthetic emitter failure".to_string()),
        );

        assert!(!running.load(Ordering::Acquire));
        assert_eq!(emitted.load(Ordering::Relaxed), 0);
        assert_eq!(
            error.lock().expect("error lock").as_deref(),
            Some("synthetic emitter failure")
        );
    }
}
