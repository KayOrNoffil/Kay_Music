use std::sync::mpsc;
use std::thread::{self, JoinHandle};

/// Handle to manage the emitter thread lifecycle.
///
/// Phase 1 has no frontend integration: frames and statuses are logged to
/// stderr instead of being emitted through `AppHandle::emit`.
pub struct EmitterHandle {
    frame_handle: Option<JoinHandle<()>>,
    status_handle: Option<JoinHandle<()>>,
}

impl EmitterHandle {
    pub fn new(
        frame_rx: mpsc::Receiver<crate::audio_frame::AudioFrame>,
        status_rx: mpsc::Receiver<crate::audio_frame::PlaybackStatus>,
    ) -> Self {
        // Frame emitter thread
        let frame_handle = thread::Builder::new()
            .name("kay-emitter-frame".to_string())
            .spawn(move || {
                let mut total = 0_u64;
                let mut last_sequence = 0_u64;
                while let Ok(frame) = frame_rx.recv() {
                    total += 1;
                    last_sequence = frame.sequence;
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
                    if total.is_multiple_of(30) {
                        eprintln!(
                            "[kay-emitter] frames={total} last_sequence={last_sequence} rms={:.3} peak={:.3} low={:.3} mid={:.3} high={:.3}",
                            frame.rms, frame.peak, frame.low, frame.mid, frame.high
                        );
                    }
                }
                eprintln!(
                    "[kay-emitter] frame channel closed after {total} frames (last_sequence={last_sequence})"
                );
            })
            .expect("failed to spawn frame emitter thread");

        // Status emitter thread
        let status_handle = thread::Builder::new()
            .name("kay-emitter-status".to_string())
            .spawn(move || {
                while let Ok(status) = status_rx.recv() {
                    eprintln!(
                        "[kay-emitter] status running={} source={:?} emitted={} error={:?}",
                        status.running, status.source, status.emitted_frames, status.error
                    );
                }
                eprintln!("[kay-emitter] status channel closed");
            })
            .expect("failed to spawn status emitter thread");

        Self {
            frame_handle: Some(frame_handle),
            status_handle: Some(status_handle),
        }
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

/// Start the emitter threads.
pub fn start_emitter(
    frame_rx: mpsc::Receiver<crate::audio_frame::AudioFrame>,
    status_rx: mpsc::Receiver<crate::audio_frame::PlaybackStatus>,
) -> EmitterHandle {
    EmitterHandle::new(frame_rx, status_rx)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn emitter_threads_exit_when_channels_close() {
        let (frame_tx, frame_rx) = mpsc::sync_channel(4);
        let (status_tx, status_rx) = mpsc::sync_channel(4);

        let handle = EmitterHandle::new(frame_rx, status_rx);
        drop(frame_tx);
        drop(status_tx);

        handle.join();
    }
}
