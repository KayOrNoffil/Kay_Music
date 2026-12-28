use std::sync::{Arc, Mutex};
use std::time::Instant;

use gstreamer as gst;
use gstreamer_app::{AppSink, AppSinkCallbacks};

use crate::audio_frame::{AudioFrame, AudioFrameSource, PlaybackStatus};
use crate::block_assembler::{AssemblerConfig, AssemblerError, BlockAssembler, TimelineStats};

/// Errors that can occur in the GstTap
#[derive(Debug, thiserror::Error)]
pub enum GstTapError {
    #[error("appsink sample has no buffer")]
    NoBuffer,
    #[error("failed to map appsink buffer: {0}")]
    BufferMap(String),
    #[error("appsink buffer size not frame-aligned")]
    BufferNotAligned,
    #[error("block assembler error: {0}")]
    Assembler(#[from] AssemblerError),
    #[error("frame channel disconnected")]
    ChannelDisconnected,
    #[error("fatal error: {0}")]
    FatalError(String),
}

/// Configuration for GstTap
pub struct GstTapConfig {
    pub target_frames: usize,
    pub channel_capacity: usize,
    /// Load identity stamped on every frame/status produced by this tap.
    pub load_id: u64,
    /// Track path/URI stamped on every frame/status produced by this tap.
    pub track_path: Option<String>,
}

impl Default for GstTapConfig {
    fn default() -> Self {
        Self {
            target_frames: 1600,
            channel_capacity: 60,
            load_id: 0,
            track_path: None,
        }
    }
}

/// Snapshot of tap/assembly counters used for the Stage 5 report.
#[derive(Debug, Clone, Default)]
pub struct TapMetrics {
    pub buffers: u64,
    pub input_frames: u64,
    pub blocks: u64,
    pub full_blocks: u64,
    pub partial_blocks: u64,
    pub frames_in_blocks: u64,
    pub invalid_frames: u64,
    pub emitted_frames: u64,
    pub dropped_frames: u64,
    pub first_frame_sequence: Option<u64>,
    pub last_frame_sequence: Option<u64>,
    pub callback_count: u64,
    pub callback_total_ms: f64,
    pub callback_max_ms: f64,
}

/// State shared between appsink callback and main thread
pub struct GstTapState {
    assembler: BlockAssembler,
    fatal_error: Option<String>,
    first_buffer_ms: Option<f64>,
    started_at: Option<Instant>,
    running_status_sent: bool,
    finished: bool,
    emitted_frames: u64,
    dropped_frames: u64,
    first_frame_sequence: Option<u64>,
    last_frame_sequence: Option<u64>,
    callback_count: u64,
    callback_total_ms: f64,
    callback_max_ms: f64,
    load_id: u64,
    track_path: Option<String>,
}

impl GstTapState {
    pub fn new(config: GstTapConfig) -> Result<Self, GstTapError> {
        let GstTapConfig {
            target_frames,
            load_id,
            track_path,
            ..
        } = config;
        let assembler_config = AssemblerConfig {
            sample_rate_hz: 48_000,
            target_frames,
            pts_tolerance_ns: 1_000_000,
        };
        let assembler = BlockAssembler::new(assembler_config).map_err(GstTapError::Assembler)?;

        Ok(Self {
            assembler,
            fatal_error: None,
            first_buffer_ms: None,
            started_at: None,
            running_status_sent: false,
            finished: false,
            emitted_frames: 0,
            dropped_frames: 0,
            first_frame_sequence: None,
            last_frame_sequence: None,
            callback_count: 0,
            callback_total_ms: 0.0,
            callback_max_ms: 0.0,
            load_id,
            track_path,
        })
    }

    pub fn fatal_error(&self) -> Option<&String> {
        self.fatal_error.as_ref()
    }

    pub fn set_fatal_error(&mut self, error: String) {
        if self.fatal_error.is_none() {
            self.fatal_error = Some(error);
        }
    }
}

/// GstTap handles the appsink callback and bounded frame emission.
pub struct GstTap {
    state: Arc<Mutex<GstTapState>>,
    frame_tx: std::sync::mpsc::SyncSender<AudioFrame>,
    status_tx: std::sync::mpsc::SyncSender<PlaybackStatus>,
    frame_rx: Option<std::sync::mpsc::Receiver<AudioFrame>>,
    status_rx: Option<std::sync::mpsc::Receiver<PlaybackStatus>>,
}

impl GstTap {
    /// Create a new GstTap. Receivers are retained by the tap and handed to
    /// the emitter via [`GstTap::take_receivers`].
    pub fn new(config: GstTapConfig) -> Result<Self, GstTapError> {
        let channel_capacity = config.channel_capacity.max(1);
        let state = Arc::new(Mutex::new(GstTapState::new(config)?));
        let (frame_tx, frame_rx) = std::sync::mpsc::sync_channel(channel_capacity);
        let (status_tx, status_rx) = std::sync::mpsc::sync_channel(10);

        Ok(Self {
            state,
            frame_tx,
            status_tx,
            frame_rx: Some(frame_rx),
            status_rx: Some(status_rx),
        })
    }

    /// Take the receivers for the emitter threads.
    pub fn take_receivers(
        &mut self,
    ) -> (
        std::sync::mpsc::Receiver<AudioFrame>,
        std::sync::mpsc::Receiver<PlaybackStatus>,
    ) {
        (
            self.frame_rx.take().expect("frame receiver already taken"),
            self.status_rx
                .take()
                .expect("status receiver already taken"),
        )
    }

    /// Marks the start instant used for first-buffer latency measurement.
    pub fn mark_started(&self) {
        if let Ok(mut guard) = self.state.lock() {
            guard.started_at = Some(Instant::now());
        }
    }

    /// Install appsink callbacks. The callback runs on a GStreamer streaming
    /// thread and performs bounded work only (no blocking sends, no Tauri).
    pub fn install(&self, appsink: &AppSink) {
        let state = Arc::clone(&self.state);
        let frame_tx = self.frame_tx.clone();
        let status_tx = self.status_tx.clone();

        let callbacks = AppSinkCallbacks::builder()
            .new_sample(move |appsink| {
                let callback_started = Instant::now();
                let mut guard = match state.lock() {
                    Ok(g) => g,
                    Err(_) => return Err(gst::FlowError::Error),
                };

                if guard.fatal_error.is_some() {
                    return Err(gst::FlowError::Error);
                }

                let sample = match appsink.pull_sample() {
                    Ok(s) => s,
                    Err(e) => {
                        guard.set_fatal_error(format!("failed to pull appsink sample: {e}"));
                        return Err(gst::FlowError::Error);
                    }
                };

                if let Err(e) = Self::process_sample(&sample, &mut guard, &frame_tx, &status_tx) {
                    guard.set_fatal_error(e.to_string());
                    return Err(gst::FlowError::Error);
                }

                let callback_ms = callback_started.elapsed().as_secs_f64() * 1000.0;
                guard.callback_count = guard.callback_count.saturating_add(1);
                guard.callback_total_ms += callback_ms;
                guard.callback_max_ms = guard.callback_max_ms.max(callback_ms);

                Ok(gst::FlowSuccess::Ok)
            })
            .build();

        appsink.set_callbacks(callbacks);
    }

    fn process_sample(
        sample: &gst::Sample,
        state: &mut GstTapState,
        frame_tx: &std::sync::mpsc::SyncSender<AudioFrame>,
        status_tx: &std::sync::mpsc::SyncSender<PlaybackStatus>,
    ) -> Result<(), GstTapError> {
        let buffer = sample.buffer().ok_or(GstTapError::NoBuffer)?;

        let pts_ns = buffer.pts().map(|pts| pts.nseconds());
        let duration_ns = buffer.duration().map(|dur| dur.nseconds());
        let discont_flag = buffer.flags().contains(gst::BufferFlags::DISCONT);

        let map = buffer
            .map_readable()
            .map_err(|e| GstTapError::BufferMap(e.to_string()))?;
        let data = map.as_slice();

        const FRAME_BYTES: usize = 8; // 2 channels * 4 bytes (f32)
        if !data.len().is_multiple_of(FRAME_BYTES) {
            return Err(GstTapError::BufferNotAligned);
        }

        let mut samples = Vec::with_capacity(data.len() / 4);
        for sample_bytes in data.chunks_exact(4) {
            samples.push(f32::from_le_bytes([
                sample_bytes[0],
                sample_bytes[1],
                sample_bytes[2],
                sample_bytes[3],
            ]));
        }

        state
            .assembler
            .push_buffer(&samples, pts_ns, duration_ns, discont_flag)
            .map_err(GstTapError::Assembler)?;

        // Drain completed blocks immediately to keep assembler memory bounded.
        let blocks = state.assembler.take_blocks();
        Self::emit_blocks(state, frame_tx, blocks)?;

        if state.first_buffer_ms.is_none()
            && let Some(started) = state.started_at
        {
            state.first_buffer_ms = Some(started.elapsed().as_secs_f64() * 1000.0);
        }

        if !state.running_status_sent {
            state.running_status_sent = true;
            let status = PlaybackStatus {
                running: true,
                source: AudioFrameSource::Live,
                target_fps: 30,
                emitted_frames: 0,
                error: None,
                position_ms: None,
                duration_ms: None,
                volume: None,
                ended: false,
                playback_sequence: 0,
                load_id: state.load_id,
                track_path: state.track_path.clone(),
            };
            let _ = status_tx.try_send(status);
        }

        Ok(())
    }

    fn emit_blocks(
        state: &mut GstTapState,
        frame_tx: &std::sync::mpsc::SyncSender<AudioFrame>,
        blocks: Vec<crate::block_assembler::AudioBlock>,
    ) -> Result<(), GstTapError> {
        for block in blocks {
            let frame = AudioFrame::from_block(
                &block,
                block.sequence,
                block.start_pts_ns.unwrap_or(0) / 1_000_000,
                AudioFrameSource::Live,
                state.load_id,
                state.track_path.clone(),
            );
            if frame.validate().is_err() {
                // Invalid feature values are dropped rather than forwarded.
                continue;
            }
            let sequence = frame.sequence;

            match frame_tx.try_send(frame) {
                Ok(()) => {
                    state.emitted_frames += 1;
                    if state.first_frame_sequence.is_none() {
                        state.first_frame_sequence = Some(sequence);
                    }
                    state.last_frame_sequence = Some(sequence);
                }
                // Visualizer tolerates occasional drops: never block the
                // GStreamer streaming thread.
                Err(std::sync::mpsc::TrySendError::Full(_)) => {
                    state.dropped_frames += 1;
                }
                Err(std::sync::mpsc::TrySendError::Disconnected(_)) => {
                    return Err(GstTapError::ChannelDisconnected);
                }
            }
        }
        Ok(())
    }

    /// Flush the assembler at EOS (or after a fatal error), emitting the final
    /// partial block and a stopped status. Safe to call more than once.
    pub fn finish_and_flush(&self) {
        let Ok(mut guard) = self.state.lock() else {
            return;
        };
        if guard.finished {
            return;
        }
        guard.finished = true;

        if let Err(e) = guard.assembler.finish(None) {
            guard.set_fatal_error(format!("EOS flush failed: {e}"));
        }

        let blocks = guard.assembler.take_blocks();
        if let Err(e) = Self::emit_blocks(&mut guard, &self.frame_tx, blocks) {
            guard.set_fatal_error(e.to_string());
        }

        let status = PlaybackStatus::stopped_for_load(
            guard.fatal_error.clone(),
            guard.emitted_frames,
            AudioFrameSource::Live,
            guard.load_id,
            guard.track_path.clone(),
        );
        let _ = self.status_tx.try_send(status);
    }

    /// Returns a snapshot of tap counters for reporting.
    pub fn metrics(&self) -> TapMetrics {
        let Ok(guard) = self.state.lock() else {
            return TapMetrics::default();
        };
        let assembly = guard.assembler.stats();
        TapMetrics {
            buffers: assembly.buffers,
            input_frames: assembly.input_frames,
            blocks: assembly.blocks,
            full_blocks: assembly.full_blocks,
            partial_blocks: assembly.partial_blocks,
            frames_in_blocks: assembly.frames_in_blocks,
            invalid_frames: assembly.invalid_frames,
            emitted_frames: guard.emitted_frames,
            dropped_frames: guard.dropped_frames,
            first_frame_sequence: guard.first_frame_sequence,
            last_frame_sequence: guard.last_frame_sequence,
            callback_count: guard.callback_count,
            callback_total_ms: guard.callback_total_ms,
            callback_max_ms: guard.callback_max_ms,
        }
    }

    pub fn timeline(&self) -> TimelineStats {
        let Ok(guard) = self.state.lock() else {
            return TimelineStats::default();
        };
        guard.assembler.timeline().clone()
    }

    pub fn fatal_error(&self) -> Option<String> {
        self.state
            .lock()
            .ok()
            .and_then(|guard| guard.fatal_error.clone())
    }

    pub fn first_buffer_ms(&self) -> Option<f64> {
        self.state
            .lock()
            .ok()
            .and_then(|guard| guard.first_buffer_ms)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn gst_tap_config_default() {
        let config = GstTapConfig::default();
        assert_eq!(config.target_frames, 1600);
        assert_eq!(config.channel_capacity, 60);
    }

    #[test]
    fn gst_tap_state_creation() {
        let config = GstTapConfig::default();
        let state = GstTapState::new(config);
        assert!(state.is_ok());
    }

    #[test]
    fn gst_tap_receivers_can_be_taken_once() {
        let mut tap = GstTap::new(GstTapConfig::default()).expect("tap");
        let (_frame_rx, _status_rx) = tap.take_receivers();
        assert_eq!(tap.metrics().emitted_frames, 0);
        assert_eq!(tap.metrics().dropped_frames, 0);
    }
}
