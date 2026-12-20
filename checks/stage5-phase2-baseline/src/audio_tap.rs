//! Appsink sample decoding and tap state.
//!
//! The callback owns no IPC or UI handle. Samples are copied into a bounded
//! interleaved stereo ring buffer, assembled into DSP blocks, and summarized
//! in memory. Raw PCM never crosses this module boundary.

use std::time::Instant;

use gstreamer as gst;
use gstreamer_audio::{AudioFormat, AudioInfo, AudioLayout};

use crate::audio_ring::{
    AssemblerConfig, AssemblerError, AssemblyStats, AudioBlock, BlockAssembler, TimelineStats,
};

pub const FRAME_BYTES: usize = 8;
pub const SAMPLE_BYTES: usize = 4;

#[derive(Debug, Clone, Default)]
pub struct CaptureMetrics {
    pub buffers: u64,
    pub bytes: u64,
    pub frames: u64,
    pub samples: u64,
    pub non_finite_samples: u64,
}

#[derive(Debug, Clone)]
pub struct AudioTapState {
    assembler: BlockAssembler,
    capture: CaptureMetrics,
    caps: Option<String>,
    caps_valid: bool,
    started_at: Option<Instant>,
    first_buffer_ms: Option<f64>,
    fatal_error: Option<String>,
}

impl AudioTapState {
    pub fn new(config: AssemblerConfig) -> Result<Self, AssemblerError> {
        Ok(Self {
            assembler: BlockAssembler::new(config)?,
            capture: CaptureMetrics::default(),
            caps: None,
            caps_valid: false,
            started_at: None,
            first_buffer_ms: None,
            fatal_error: None,
        })
    }

    pub fn start(&mut self, started_at: Instant) {
        self.started_at = Some(started_at);
    }

    pub fn observe_sample(&mut self, sample: &gst::Sample) -> Result<(), String> {
        let caps = sample
            .caps()
            .ok_or_else(|| "appsink sample has no caps".to_string())?;

        if self.caps.is_none() {
            self.caps = Some(caps.to_string());
            let info = AudioInfo::from_caps(caps)
                .map_err(|error| format!("failed to parse appsink caps: {error}"))?;
            let valid = info.format() == AudioFormat::F32le
                && info.layout() == AudioLayout::Interleaved
                && info.rate() == crate::audio_ring::SAMPLE_RATE_HZ
                && info.channels() == crate::audio_ring::CHANNELS as u32
                && info.bpf() == FRAME_BYTES as u32;
            if !valid {
                return Err(format!(
                    "unexpected appsink caps: {}, rate={}, channels={}, format={:?}, layout={:?}, bpf={}",
                    caps,
                    info.rate(),
                    info.channels(),
                    info.format(),
                    info.layout(),
                    info.bpf()
                ));
            }
            self.caps_valid = true;
        }

        let buffer = sample
            .buffer()
            .ok_or_else(|| "appsink sample has no buffer".to_string())?;
        let pts_ns = buffer.pts().map(|pts| pts.nseconds());
        let duration_ns = buffer.duration().map(|duration| duration.nseconds());
        let discont_flag = buffer.flags().contains(gst::BufferFlags::DISCONT);

        let map = buffer
            .map_readable()
            .map_err(|error| format!("failed to map appsink buffer: {error}"))?;
        let data = map.as_slice();
        if !data.len().is_multiple_of(FRAME_BYTES) {
            return Err(format!(
                "appsink buffer size {} is not frame-aligned",
                data.len()
            ));
        }

        let frames = data.len() / FRAME_BYTES;
        let mut samples = Vec::with_capacity(data.len() / SAMPLE_BYTES);
        let mut non_finite_samples = 0_u64;
        for sample_bytes in data.chunks_exact(SAMPLE_BYTES) {
            let value = f32::from_le_bytes([
                sample_bytes[0],
                sample_bytes[1],
                sample_bytes[2],
                sample_bytes[3],
            ]);
            if !value.is_finite() {
                non_finite_samples += 1;
            }
            samples.push(value);
        }

        self.capture.buffers += 1;
        self.capture.bytes += data.len() as u64;
        self.capture.frames += frames as u64;
        self.capture.samples += samples.len() as u64;
        self.capture.non_finite_samples += non_finite_samples;

        self.assembler
            .push_buffer(&samples, pts_ns, duration_ns, discont_flag)
            .map_err(|error| format!("failed to assemble audio block: {error}"))?;

        if self.first_buffer_ms.is_none() {
            self.first_buffer_ms = self
                .started_at
                .map(|started_at| started_at.elapsed().as_secs_f64() * 1000.0);
        }

        Ok(())
    }

    pub fn finish(&mut self, expected_end_ns: Option<u64>) -> Result<(), String> {
        self.assembler
            .finish(expected_end_ns)
            .map_err(|error| format!("failed to finalize audio blocks: {error}"))
    }

    pub fn set_fatal_error(&mut self, error: String) {
        self.fatal_error = Some(error);
    }

    pub fn fatal_error(&self) -> Option<&str> {
        self.fatal_error.as_deref()
    }

    pub fn capture(&self) -> &CaptureMetrics {
        &self.capture
    }

    pub fn caps(&self) -> Option<&str> {
        self.caps.as_deref()
    }

    pub fn caps_valid(&self) -> bool {
        self.caps_valid
    }

    pub fn first_buffer_ms(&self) -> Option<f64> {
        self.first_buffer_ms
    }

    pub fn blocks(&self) -> &[AudioBlock] {
        self.assembler.blocks()
    }

    pub fn assembly_stats(&self) -> &AssemblyStats {
        self.assembler.stats()
    }

    pub fn timeline(&self) -> &TimelineStats {
        self.assembler.timeline()
    }
}
