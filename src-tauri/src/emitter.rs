use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread::{self, JoinHandle};

use tauri::{AppHandle, Emitter};

use crate::audio_frame::{AUDIO_FRAME_EVENT, AudioFrame, PlaybackStatus};

/// Destination for AudioFrame/PlaybackStatus events produced by the emitter
/// threads. Implementations must be thread-safe because the threads outlive
/// the caller that starts them.
pub trait EventSink: Send + Sync + 'static {
    fn emit_frame(&self, frame: &AudioFrame);
    fn emit_status(&self, status: &PlaybackStatus);

    /// Log sinks print periodic summaries and channel-close diagnostics.
    fn is_log(&self) -> bool {
        false
    }
}

/// Emits frames through Tauri. Live `audio-status` events are owned by the
/// PlaybackService (authoritative position/duration/volume), so the tap status
/// stream is drained here but not forwarded to avoid conflicting snapshots.
pub struct TauriEventSink {
    app: AppHandle,
}

impl TauriEventSink {
    pub fn new(app: AppHandle) -> Self {
        Self { app }
    }
}

impl EventSink for TauriEventSink {
    fn emit_frame(&self, frame: &AudioFrame) {
        if let Err(error) = self.app.emit(AUDIO_FRAME_EVENT, frame) {
            log::debug!("failed to emit audio frame: {error}");
        }
    }

    fn emit_status(&self, _status: &PlaybackStatus) {}
}

/// Log-only sink used by E2E probes, unit tests, and headless pipelines.
pub struct LogEventSink;

impl EventSink for LogEventSink {
    fn emit_frame(&self, frame: &AudioFrame) {
        log::debug!(
            "AudioFrame: seq={}, ts={}, rms={:.3}, peak={:.3}, low={:.3}, mid={:.3}, high={:.3}, source={:?}",
            frame.sequence,
            frame.timestamp_ms,
            frame.rms,
            frame.peak,
            frame.low,
            frame.mid,
            frame.high,
            frame.source
        );
    }

    fn emit_status(&self, status: &PlaybackStatus) {
        eprintln!(
            "[kay-emitter] status running={} source={:?} emitted={} error={:?}",
            status.running, status.source, status.emitted_frames, status.error
        );
    }

    fn is_log(&self) -> bool {
        true
    }
}

/// Handle to manage the emitter thread lifecycle.
pub struct EmitterHandle {
    frame_handle: Option<JoinHandle<()>>,
    status_handle: Option<JoinHandle<()>>,
    enabled: Arc<AtomicBool>,
}

impl EmitterHandle {
    pub fn new(
        frame_rx: std::sync::mpsc::Receiver<AudioFrame>,
        status_rx: std::sync::mpsc::Receiver<PlaybackStatus>,
        sink: Box<dyn EventSink>,
    ) -> Self {
        let enabled = Arc::new(AtomicBool::new(true));
        let sink: Arc<dyn EventSink> = Arc::from(sink);
        let is_log = sink.is_log();

        let frame_enabled = Arc::clone(&enabled);
        let frame_sink = Arc::clone(&sink);
        let frame_handle = thread::Builder::new()
            .name("kay-emitter-frame".to_string())
            .spawn(move || {
                let mut total = 0_u64;
                let mut last_sequence = 0_u64;
                while let Ok(frame) = frame_rx.recv() {
                    total += 1;
                    last_sequence = frame.sequence;
                    if frame_enabled.load(Ordering::Acquire) {
                        frame_sink.emit_frame(&frame);
                    }
                    if is_log && total.is_multiple_of(30) {
                        eprintln!(
                            "[kay-emitter] frames={total} last_sequence={last_sequence} rms={:.3} peak={:.3} low={:.3} mid={:.3} high={:.3}",
                            frame.rms, frame.peak, frame.low, frame.mid, frame.high
                        );
                    }
                }
                if is_log {
                    eprintln!(
                        "[kay-emitter] frame channel closed after {total} frames (last_sequence={last_sequence})"
                    );
                }
            })
            .expect("failed to spawn frame emitter thread");

        let status_enabled = Arc::clone(&enabled);
        let status_handle = thread::Builder::new()
            .name("kay-emitter-status".to_string())
            .spawn(move || {
                while let Ok(status) = status_rx.recv() {
                    if status_enabled.load(Ordering::Acquire) {
                        sink.emit_status(&status);
                    }
                }
                if is_log {
                    eprintln!("[kay-emitter] status channel closed");
                }
            })
            .expect("failed to spawn status emitter thread");

        Self {
            frame_handle: Some(frame_handle),
            status_handle: Some(status_handle),
            enabled,
        }
    }

    /// Stop forwarding events. Threads keep draining their channels so the
    /// GStreamer callback never blocks on a closed/disconnected receiver.
    pub fn disable(&self) {
        self.enabled.store(false, Ordering::Release);
    }

    /// Wait for both emitter threads to finish. Only call after all senders
    /// have been dropped, otherwise this blocks until the channels close.
    pub fn join(mut self) {
        if let Some(handle) = self.frame_handle.take() {
            let _ = handle.join();
        }
        if let Some(handle) = self.status_handle.take() {
            let _ = handle.join();
        }
    }
}

impl Drop for EmitterHandle {
    fn drop(&mut self) {
        self.enabled.store(false, Ordering::Release);
    }
}

/// Start the emitter threads.
pub fn start_emitter(
    frame_rx: std::sync::mpsc::Receiver<AudioFrame>,
    status_rx: std::sync::mpsc::Receiver<PlaybackStatus>,
    sink: Box<dyn EventSink>,
) -> EmitterHandle {
    EmitterHandle::new(frame_rx, status_rx, sink)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::audio_frame::{AudioFrameSource, PlaybackStatus};
    use std::sync::Mutex;

    fn test_frame(sequence: u64) -> AudioFrame {
        AudioFrame {
            sequence,
            timestamp_ms: sequence * 33,
            rms: 0.2,
            peak: 0.3,
            low: 0.1,
            mid: 0.2,
            high: 0.1,
            source: AudioFrameSource::Live,
            load_id: 1,
            track_path: Some("/music/test.wav".to_string()),
        }
    }

    #[test]
    fn emitter_threads_exit_when_channels_close() {
        let (frame_tx, frame_rx) = std::sync::mpsc::sync_channel(4);
        let (status_tx, status_rx) = std::sync::mpsc::sync_channel(4);

        let handle = EmitterHandle::new(frame_rx, status_rx, Box::new(LogEventSink));
        drop(frame_tx);
        drop(status_tx);

        handle.join();
    }

    #[test]
    fn emitter_forwards_frames_and_statuses_to_sink() {
        let (frame_tx, frame_rx) = std::sync::mpsc::sync_channel(8);
        let (status_tx, status_rx) = std::sync::mpsc::sync_channel(8);
        let records = Arc::new(Mutex::new((Vec::new(), Vec::new())));

        struct SharedSink(Arc<Mutex<(Vec<u64>, Vec<PlaybackStatus>)>>);

        impl EventSink for SharedSink {
            fn emit_frame(&self, frame: &AudioFrame) {
                self.0.lock().expect("records lock").0.push(frame.sequence);
            }

            fn emit_status(&self, status: &PlaybackStatus) {
                self.0.lock().expect("records lock").1.push(status.clone());
            }
        }

        let handle = EmitterHandle::new(
            frame_rx,
            status_rx,
            Box::new(SharedSink(Arc::clone(&records))),
        );

        frame_tx.send(test_frame(1)).expect("send frame");
        frame_tx.send(test_frame(2)).expect("send frame");
        status_tx
            .send(PlaybackStatus::stopped(None, 2, AudioFrameSource::Live))
            .expect("send status");
        drop(frame_tx);
        drop(status_tx);
        handle.join();

        let records = records.lock().expect("records lock");
        assert_eq!(records.0, vec![1, 2]);
        assert_eq!(records.1.len(), 1);
        assert!(!records.1[0].running);
    }
}
