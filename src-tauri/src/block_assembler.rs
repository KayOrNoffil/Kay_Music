//! PTS-aware stereo ring buffering and DSP block assembly.
//!
//! Input arrives as arbitrary-sized interleaved stereo buffers. The ring
//! buffer accumulates frames and emits fixed-size DSP blocks of
//! `target_frames`, independent of the incoming GStreamer buffer size. A final
//! partial block is emitted at EOS or before a timeline reset. PTS gaps,
//! buffer `DISCONT` flags, non-monotonic timestamps, and duration/sample-count
//! mismatches are recorded separately.

use std::collections::VecDeque;
use std::fmt;

use crate::dsp::{AudioFeatures, DspConfig, DspCore, DspError};

pub const SAMPLE_RATE_HZ: u32 = 48_000;
pub const CHANNELS: usize = 2;
pub const TARGET_FRAMES: usize = 1600;
pub const PTS_TOLERANCE_NS: u64 = 1_000_000;
pub const NANOS_PER_SECOND: u64 = 1_000_000_000;

#[derive(Debug, Clone, Copy, Eq, PartialEq)]
pub struct AssemblerConfig {
    pub sample_rate_hz: u32,
    pub target_frames: usize,
    pub pts_tolerance_ns: u64,
}

impl Default for AssemblerConfig {
    fn default() -> Self {
        Self {
            sample_rate_hz: SAMPLE_RATE_HZ,
            target_frames: TARGET_FRAMES,
            pts_tolerance_ns: PTS_TOLERANCE_NS,
        }
    }
}

impl AssemblerConfig {
    pub fn validate(self) -> Result<Self, AssemblerError> {
        if self.sample_rate_hz == 0 {
            return Err(AssemblerError::InvalidSampleRate);
        }
        if self.target_frames == 0 {
            return Err(AssemblerError::InvalidTargetFrames);
        }
        Ok(self)
    }

    pub fn block_duration_ns(self) -> u64 {
        frames_to_ns(self.target_frames, self.sample_rate_hz)
    }
}

#[derive(Debug, Clone, Copy, Eq, PartialEq)]
pub enum AssemblerError {
    InvalidSampleRate,
    InvalidTargetFrames,
    OddInterleavedSampleCount(usize),
    AlreadyFinished,
    Dsp(DspError),
}

impl fmt::Display for AssemblerError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidSampleRate => formatter.write_str("sample rate must be greater than zero"),
            Self::InvalidTargetFrames => {
                formatter.write_str("target frames must be greater than zero")
            }
            Self::OddInterleavedSampleCount(count) => write!(
                formatter,
                "interleaved sample count must be even, received {count}"
            ),
            Self::AlreadyFinished => formatter.write_str("assembler is already finished"),
            Self::Dsp(error) => write!(formatter, "DSP error: {error}"),
        }
    }
}

impl std::error::Error for AssemblerError {}

#[derive(Debug, Clone, Copy, Eq, PartialEq)]
pub enum BlockFlushReason {
    Eos,
    Discontinuity,
}

#[derive(Debug, Clone)]
pub struct AudioBlock {
    pub sequence: u64,
    pub start_pts_ns: Option<u64>,
    pub end_pts_ns: Option<u64>,
    pub frames: usize,
    pub partial: bool,
    pub flush_reason: Option<BlockFlushReason>,
    pub features: AudioFeatures,
}

#[derive(Debug, Clone, Copy, Default)]
pub struct TimingReport {
    pub discontinuity: bool,
    pub discont_flag: bool,
    pub pts_gap: bool,
    pub non_monotonic: bool,
    pub missing_pts: bool,
    pub missing_duration: bool,
    pub duration_mismatch: bool,
    pub continuity_error_ns: Option<u64>,
}

#[derive(Debug, Clone, Default)]
pub struct TimelineStats {
    pub buffers: u64,
    pub missing_pts: u64,
    pub missing_duration: u64,
    pub duration_mismatches: u64,
    pub non_monotonic: u64,
    pub pts_discontinuities: u64,
    pub discont_flags: u64,
    pub continuity_checked: u64,
    pub continuity_unchecked: u64,
    pub max_continuity_error_ns: Option<u64>,
    pub first_pts_ns: Option<u64>,
    pub last_buffer_pts_ns: Option<u64>,
    pub last_buffer_duration_ns: Option<u64>,
    pub last_buffer_end_ns: Option<u64>,
    pub expected_end_ns: Option<u64>,
    pub end_checked: bool,
    pub end_error_ns: Option<u64>,
}

#[derive(Debug, Clone, Default)]
pub struct AssemblyStats {
    pub buffers: u64,
    pub input_frames: u64,
    pub blocks: u64,
    pub full_blocks: u64,
    pub partial_blocks: u64,
    pub frames_in_blocks: u64,
    pub invalid_frames: u64,
    pub max_rms: f32,
    pub max_peak: f32,
    pub max_low: f32,
    pub max_mid: f32,
    pub max_high: f32,
    pub discontinuity_resets: u64,
    pub discontinuity_partials: u64,
    pub manual_resets: u64,
    pub discarded_frames_on_reset: u64,
    pub final_partial_frames: usize,
}

#[derive(Debug, Clone, Copy)]
pub struct BufferTiming {
    pub frames: usize,
    pub pts_ns: Option<u64>,
    pub duration_ns: Option<u64>,
    pub discont_flag: bool,
}

#[derive(Debug, Clone, Copy)]
struct PreviousBuffer {
    pts_ns: Option<u64>,
    duration_ns: u64,
}

#[derive(Debug, Clone)]
pub struct TimelineTracker {
    sample_rate_hz: u32,
    tolerance_ns: u64,
    previous: Option<PreviousBuffer>,
    last_seen_pts_ns: Option<u64>,
    stats: TimelineStats,
}

impl TimelineTracker {
    pub fn new(config: AssemblerConfig) -> Self {
        Self {
            sample_rate_hz: config.sample_rate_hz,
            tolerance_ns: config.pts_tolerance_ns,
            previous: None,
            last_seen_pts_ns: None,
            stats: TimelineStats::default(),
        }
    }

    pub fn observe(&mut self, timing: BufferTiming) -> TimingReport {
        self.stats.buffers += 1;

        let sample_duration_ns = frames_to_ns(timing.frames, self.sample_rate_hz);
        let duration_mismatch = timing.duration_ns.is_some_and(|duration_ns| {
            let expected_frames = ns_to_frames_rounded(duration_ns, self.sample_rate_hz);
            expected_frames.abs_diff(timing.frames as u64) > 1
        });
        let effective_duration_ns = timing
            .duration_ns
            .filter(|duration_ns| *duration_ns > 0)
            .unwrap_or(sample_duration_ns);

        let mut report = TimingReport {
            discont_flag: timing.discont_flag,
            missing_pts: timing.pts_ns.is_none(),
            missing_duration: timing.duration_ns.is_none(),
            duration_mismatch,
            ..TimingReport::default()
        };

        if report.missing_pts {
            self.stats.missing_pts += 1;
        }
        if report.missing_duration {
            self.stats.missing_duration += 1;
        }
        if duration_mismatch {
            self.stats.duration_mismatches += 1;
        }
        if timing.discont_flag {
            self.stats.discont_flags += 1;
            report.discontinuity = true;
        }

        if let Some(current_pts) = timing.pts_ns {
            if self.stats.first_pts_ns.is_none() {
                self.stats.first_pts_ns = Some(current_pts);
            }
            if self
                .last_seen_pts_ns
                .is_some_and(|previous_pts| current_pts < previous_pts)
            {
                self.stats.non_monotonic += 1;
                report.non_monotonic = true;
                report.discontinuity = true;
            }
            self.last_seen_pts_ns = Some(current_pts);
        }

        if let Some(previous) = self.previous {
            match (previous.pts_ns, timing.pts_ns) {
                (Some(previous_pts), Some(current_pts)) => {
                    let expected_pts = previous_pts.saturating_add(previous.duration_ns);
                    let error_ns = current_pts.abs_diff(expected_pts);
                    self.stats.continuity_checked += 1;
                    self.stats.max_continuity_error_ns = Some(
                        self.stats
                            .max_continuity_error_ns
                            .map_or(error_ns, |current_max| current_max.max(error_ns)),
                    );
                    report.continuity_error_ns = Some(error_ns);
                    if error_ns > self.tolerance_ns {
                        self.stats.pts_discontinuities += 1;
                        report.pts_gap = true;
                        report.discontinuity = true;
                    }
                }
                _ => {
                    self.stats.continuity_unchecked += 1;
                }
            }
        }

        self.stats.last_buffer_pts_ns = timing.pts_ns;
        self.stats.last_buffer_duration_ns = timing.duration_ns;
        self.stats.last_buffer_end_ns = timing
            .pts_ns
            .map(|pts| pts.saturating_add(effective_duration_ns));
        self.previous = Some(PreviousBuffer {
            pts_ns: timing.pts_ns,
            duration_ns: effective_duration_ns,
        });

        report
    }

    pub fn reset_continuity(&mut self) {
        self.previous = None;
        self.last_seen_pts_ns = None;
    }

    pub fn finalize(&mut self, expected_end_ns: Option<u64>) {
        self.stats.expected_end_ns = expected_end_ns;
        if let (Some(last_end_ns), Some(expected_end_ns)) =
            (self.stats.last_buffer_end_ns, expected_end_ns)
        {
            self.stats.end_checked = true;
            self.stats.end_error_ns = Some(last_end_ns.abs_diff(expected_end_ns));
        } else {
            self.stats.end_checked = false;
            self.stats.end_error_ns = None;
        }
    }

    pub fn stats(&self) -> &TimelineStats {
        &self.stats
    }
}

#[derive(Debug, Clone, Default)]
pub struct FrameRing {
    samples: VecDeque<f32>,
}

impl FrameRing {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn len_frames(&self) -> usize {
        self.samples.len() / CHANNELS
    }

    pub fn is_empty(&self) -> bool {
        self.samples.is_empty()
    }

    pub fn push_interleaved(&mut self, samples: &[f32]) -> Result<(), AssemblerError> {
        if !samples.len().is_multiple_of(CHANNELS) {
            return Err(AssemblerError::OddInterleavedSampleCount(samples.len()));
        }
        self.samples.extend(samples);
        Ok(())
    }

    pub fn pop_frames(&mut self, frames: usize) -> Option<Vec<f32>> {
        if frames == 0 || self.len_frames() < frames {
            return None;
        }

        let sample_count = frames.checked_mul(CHANNELS)?;
        let mut block = Vec::with_capacity(sample_count);
        for _ in 0..sample_count {
            block.push(self.samples.pop_front()?);
        }
        Some(block)
    }

    pub fn drain(&mut self) -> Vec<f32> {
        self.samples.drain(..).collect()
    }

    pub fn clear(&mut self) {
        self.samples.clear()
    }
}

#[derive(Debug, Clone)]
pub struct BlockAssembler {
    config: AssemblerConfig,
    dsp: DspCore,
    ring: FrameRing,
    timeline: TimelineTracker,
    pending_start_pts_ns: Option<u64>,
    next_sequence: u64,
    blocks: Vec<AudioBlock>,
    stats: AssemblyStats,
    finished: bool,
}

impl BlockAssembler {
    pub fn new(config: AssemblerConfig) -> Result<Self, AssemblerError> {
        let config = config.validate()?;
        let dsp_config = DspConfig {
            sample_rate_hz: config.sample_rate_hz,
            ..DspConfig::default()
        };
        let dsp = DspCore::new(dsp_config).map_err(AssemblerError::Dsp)?;

        Ok(Self {
            config,
            dsp,
            ring: FrameRing::new(),
            timeline: TimelineTracker::new(config),
            pending_start_pts_ns: None,
            next_sequence: 0,
            blocks: Vec::new(),
            stats: AssemblyStats::default(),
            finished: false,
        })
    }

    pub fn push_buffer(
        &mut self,
        samples: &[f32],
        pts_ns: Option<u64>,
        duration_ns: Option<u64>,
        discont_flag: bool,
    ) -> Result<TimingReport, AssemblerError> {
        if self.finished {
            return Err(AssemblerError::AlreadyFinished);
        }
        if !samples.len().is_multiple_of(CHANNELS) {
            return Err(AssemblerError::OddInterleavedSampleCount(samples.len()));
        }

        let frames = samples.len() / CHANNELS;
        let timing = BufferTiming {
            frames,
            pts_ns,
            duration_ns,
            discont_flag,
        };
        let report = self.timeline.observe(timing);

        if report.discontinuity {
            self.stats.discontinuity_resets += 1;
            self.flush_partial(BlockFlushReason::Discontinuity)?;
            self.dsp.reset();
            self.pending_start_pts_ns = None;
        }

        if self.ring.is_empty() && self.pending_start_pts_ns.is_none() {
            self.pending_start_pts_ns = pts_ns;
        }

        self.stats.buffers += 1;
        self.stats.input_frames += frames as u64;
        self.ring.push_interleaved(samples)?;
        self.emit_full_blocks()?;

        Ok(report)
    }

    pub fn finish(&mut self, expected_end_ns: Option<u64>) -> Result<(), AssemblerError> {
        if !self.finished {
            self.flush_partial(BlockFlushReason::Eos)?;
            self.finished = true;
        }

        let expected_end_ns = expected_end_ns.or_else(|| {
            self.timeline.stats().first_pts_ns.map(|first_pts_ns| {
                first_pts_ns.saturating_add(frames_to_ns(
                    self.stats.input_frames as usize,
                    self.config.sample_rate_hz,
                ))
            })
        });
        self.timeline.finalize(expected_end_ns);
        Ok(())
    }

    pub fn reset(&mut self) {
        self.stats.manual_resets += 1;
        self.stats.discarded_frames_on_reset += self.ring.len_frames() as u64;
        self.ring.clear();
        self.dsp.reset();
        self.pending_start_pts_ns = None;
        self.timeline.reset_continuity();
    }

    pub fn config(&self) -> AssemblerConfig {
        self.config
    }

    pub fn blocks(&self) -> &[AudioBlock] {
        &self.blocks
    }

    /// Removes and returns all accumulated blocks.
    ///
    /// Real-time consumers (such as the GStreamer tap) call this after every
    /// push to keep memory bounded during long playback. Sequence numbers keep
    /// increasing across drains.
    pub fn take_blocks(&mut self) -> Vec<AudioBlock> {
        std::mem::take(&mut self.blocks)
    }

    pub fn stats(&self) -> &AssemblyStats {
        &self.stats
    }

    pub fn timeline(&self) -> &TimelineStats {
        self.timeline.stats()
    }

    fn emit_full_blocks(&mut self) -> Result<(), AssemblerError> {
        while self.ring.len_frames() >= self.config.target_frames {
            let Some(block_samples) = self.ring.pop_frames(self.config.target_frames) else {
                break;
            };
            self.emit_block(&block_samples, self.config.target_frames, false, None)?;
        }
        Ok(())
    }

    fn flush_partial(&mut self, reason: BlockFlushReason) -> Result<Option<usize>, AssemblerError> {
        let samples = self.ring.drain();
        let frames = samples.len() / CHANNELS;
        if frames == 0 {
            return Ok(None);
        }

        self.emit_block(&samples, frames, true, Some(reason))?;
        if reason == BlockFlushReason::Discontinuity {
            self.stats.discontinuity_partials += 1;
        }
        self.pending_start_pts_ns = None;
        Ok(Some(frames))
    }

    fn emit_block(
        &mut self,
        samples: &[f32],
        frames: usize,
        partial: bool,
        flush_reason: Option<BlockFlushReason>,
    ) -> Result<(), AssemblerError> {
        let features = self
            .dsp
            .process_stereo_interleaved(samples)
            .map_err(AssemblerError::Dsp)?;
        let start_pts_ns = self.pending_start_pts_ns;
        let end_pts_ns = start_pts_ns
            .map(|pts| pts.saturating_add(frames_to_ns(frames, self.config.sample_rate_hz)));
        let block = AudioBlock {
            sequence: self.next_sequence,
            start_pts_ns,
            end_pts_ns,
            frames,
            partial,
            flush_reason,
            features,
        };

        if partial {
            self.stats.partial_blocks += 1;
            if flush_reason == Some(BlockFlushReason::Eos) {
                self.stats.final_partial_frames = frames;
            }
        } else {
            self.stats.full_blocks += 1;
        }

        self.stats.blocks += 1;
        self.stats.frames_in_blocks += frames as u64;
        self.stats.invalid_frames += features.invalid_frames;
        self.stats.max_rms = self.stats.max_rms.max(features.rms);
        self.stats.max_peak = self.stats.max_peak.max(features.peak);
        self.stats.max_low = self.stats.max_low.max(features.low);
        self.stats.max_mid = self.stats.max_mid.max(features.mid);
        self.stats.max_high = self.stats.max_high.max(features.high);
        self.pending_start_pts_ns = end_pts_ns;
        self.next_sequence += 1;
        self.blocks.push(block);
        Ok(())
    }
}

pub(crate) fn frames_to_ns(frames: usize, sample_rate_hz: u32) -> u64 {
    if sample_rate_hz == 0 {
        return 0;
    }

    let nanos =
        u128::from(frames as u64) * u128::from(NANOS_PER_SECOND) / u128::from(sample_rate_hz);
    u64::try_from(nanos).unwrap_or(u64::MAX)
}

fn ns_to_frames_rounded(duration_ns: u64, sample_rate_hz: u32) -> u64 {
    if sample_rate_hz == 0 {
        return 0;
    }

    let scaled =
        u128::from(duration_ns) * u128::from(sample_rate_hz) + u128::from(NANOS_PER_SECOND / 2);
    u64::try_from(scaled / u128::from(NANOS_PER_SECOND)).unwrap_or(u64::MAX)
}

#[cfg(test)]
mod tests {
    use super::*;

    const EPSILON: f32 = 1e-6;

    fn config() -> AssemblerConfig {
        AssemblerConfig {
            sample_rate_hz: 1_000,
            target_frames: 4,
            pts_tolerance_ns: 1_000_000,
        }
    }

    fn stereo(frames: usize, left: f32, right: f32) -> Vec<f32> {
        let mut samples = Vec::with_capacity(frames * CHANNELS);
        for _ in 0..frames {
            samples.push(left);
            samples.push(right);
        }
        samples
    }

    fn ms_to_ns(milliseconds: u64) -> u64 {
        milliseconds * 1_000_000
    }

    fn assert_close(actual: f32, expected: f32) {
        assert!(
            (actual - expected).abs() <= EPSILON,
            "expected {expected}, got {actual}"
        );
    }

    #[test]
    fn ring_forms_blocks_from_arbitrary_pushes() {
        let mut ring = FrameRing::new();
        ring.push_interleaved(&stereo(1, 0.1, 0.2))
            .expect("valid push");
        ring.push_interleaved(&stereo(3, 0.3, 0.4))
            .expect("valid push");
        ring.push_interleaved(&stereo(2, 0.5, 0.6))
            .expect("valid push");

        assert_eq!(ring.len_frames(), 6);
        let first = ring.pop_frames(4).expect("full block");
        assert_eq!(first.len(), 8);
        assert_close(first[0], 0.1);
        assert_close(first[7], 0.4);
        assert_eq!(ring.len_frames(), 2);
        assert!(ring.pop_frames(3).is_none());

        let remainder = ring.drain();
        assert_eq!(remainder.len(), 4);
        assert_close(remainder[0], 0.5);
        assert!(ring.is_empty());
    }

    #[test]
    fn ring_rejects_odd_interleaved_sample_count() {
        let mut ring = FrameRing::new();
        let result = ring.push_interleaved(&[0.0; 3]);
        assert_eq!(result, Err(AssemblerError::OddInterleavedSampleCount(3)));
        assert!(ring.is_empty());
    }

    #[test]
    fn assembler_forms_target_blocks_across_buffer_boundaries() {
        let mut assembler = BlockAssembler::new(config()).expect("valid config");

        assembler
            .push_buffer(&stereo(1, 0.5, 0.5), Some(0), Some(ms_to_ns(1)), false)
            .expect("push");
        assembler
            .push_buffer(
                &stereo(3, 0.5, 0.5),
                Some(ms_to_ns(1)),
                Some(ms_to_ns(3)),
                false,
            )
            .expect("push");
        assembler
            .push_buffer(
                &stereo(2, 0.5, 0.5),
                Some(ms_to_ns(4)),
                Some(ms_to_ns(2)),
                false,
            )
            .expect("push");
        assembler
            .push_buffer(
                &stereo(4, 0.5, 0.5),
                Some(ms_to_ns(6)),
                Some(ms_to_ns(4)),
                false,
            )
            .expect("push");

        assert_eq!(assembler.stats().full_blocks, 2);
        assert_eq!(assembler.stats().partial_blocks, 0);
        assert_eq!(assembler.stats().frames_in_blocks, 8);
        assert_eq!(assembler.blocks()[0].start_pts_ns, Some(0));
        assert_eq!(assembler.blocks()[1].start_pts_ns, Some(ms_to_ns(4)));

        assembler.finish(Some(ms_to_ns(10))).expect("finish");

        assert_eq!(assembler.stats().blocks, 3);
        assert_eq!(assembler.stats().partial_blocks, 1);
        assert_eq!(assembler.stats().final_partial_frames, 2);
        assert_eq!(assembler.stats().frames_in_blocks, 10);
        assert_eq!(assembler.blocks()[2].frames, 2);
        assert!(assembler.blocks()[2].partial);
        assert_eq!(
            assembler.blocks()[2].flush_reason,
            Some(BlockFlushReason::Eos)
        );
        assert_eq!(assembler.blocks()[2].start_pts_ns, Some(ms_to_ns(8)));
        assert_eq!(assembler.timeline().end_error_ns, Some(0));
        assert!(assembler.timeline().end_checked);
        assert_close(assembler.blocks()[0].features.raw_peak, 0.5);
        assert_close(assembler.blocks()[0].features.raw_rms, 0.5);
    }

    #[test]
    fn pts_gap_flushes_partial_and_resets_alignment() {
        let mut assembler = BlockAssembler::new(config()).expect("valid config");
        let first_report = assembler
            .push_buffer(&stereo(3, 0.25, 0.25), Some(0), Some(ms_to_ns(3)), false)
            .expect("push");
        assert!(!first_report.discontinuity);

        let gap_report = assembler
            .push_buffer(
                &stereo(5, 0.25, 0.25),
                Some(ms_to_ns(10)),
                Some(ms_to_ns(5)),
                false,
            )
            .expect("push");
        assert!(gap_report.discontinuity);
        assert!(gap_report.pts_gap);
        assert_eq!(gap_report.continuity_error_ns, Some(ms_to_ns(7)));

        assembler.finish(Some(ms_to_ns(15))).expect("finish");

        assert_eq!(assembler.stats().blocks, 3);
        assert_eq!(assembler.stats().discontinuity_partials, 1);
        assert_eq!(assembler.stats().partial_blocks, 2);
        assert_eq!(assembler.blocks()[0].frames, 3);
        assert!(assembler.blocks()[0].partial);
        assert_eq!(
            assembler.blocks()[0].flush_reason,
            Some(BlockFlushReason::Discontinuity)
        );
        assert_eq!(assembler.blocks()[1].start_pts_ns, Some(ms_to_ns(10)));
        assert_eq!(assembler.blocks()[1].frames, 4);
        assert_eq!(assembler.blocks()[2].frames, 1);
        assert_eq!(assembler.blocks()[2].start_pts_ns, Some(ms_to_ns(14)));
        assert_eq!(assembler.timeline().pts_discontinuities, 1);
        assert_eq!(assembler.timeline().continuity_checked, 1);
    }

    #[test]
    fn discont_flag_resets_even_with_continuous_pts() {
        let mut assembler = BlockAssembler::new(config()).expect("valid config");
        assembler
            .push_buffer(&stereo(3, 0.25, 0.25), Some(0), Some(ms_to_ns(3)), false)
            .expect("push");
        let report = assembler
            .push_buffer(
                &stereo(3, 0.25, 0.25),
                Some(ms_to_ns(3)),
                Some(ms_to_ns(3)),
                true,
            )
            .expect("push");

        assert!(report.discontinuity);
        assert!(report.discont_flag);
        assert!(!report.pts_gap);
        assert_eq!(assembler.blocks().len(), 1);
        assert_eq!(assembler.blocks()[0].frames, 3);
        assert!(assembler.blocks()[0].partial);
        assert_eq!(assembler.timeline().discont_flags, 1);
        assert_eq!(assembler.timeline().pts_discontinuities, 0);
    }

    #[test]
    fn missing_duration_still_checks_pts_with_sample_duration() {
        let mut assembler = BlockAssembler::new(config()).expect("valid config");
        assembler
            .push_buffer(&stereo(4, 0.0, 0.0), Some(0), None, false)
            .expect("push");
        let report = assembler
            .push_buffer(&stereo(4, 0.0, 0.0), Some(ms_to_ns(4)), None, false)
            .expect("push");

        assert!(!report.discontinuity);
        assert!(report.missing_duration);
        assert_eq!(assembler.timeline().missing_duration, 2);
        assert_eq!(assembler.timeline().continuity_checked, 1);
        assert_eq!(assembler.timeline().continuity_unchecked, 0);
    }

    #[test]
    fn duration_mismatch_is_counted_separately() {
        let mut assembler = BlockAssembler::new(config()).expect("valid config");
        let report = assembler
            .push_buffer(&stereo(4, 0.0, 0.0), Some(0), Some(ms_to_ns(9)), false)
            .expect("push");

        assert!(report.duration_mismatch);
        assert_eq!(assembler.timeline().duration_mismatches, 1);
        assert_eq!(assembler.timeline().continuity_checked, 0);
    }

    #[test]
    fn non_monotonic_pts_is_a_discontinuity() {
        let mut assembler = BlockAssembler::new(config()).expect("valid config");
        assembler
            .push_buffer(
                &stereo(2, 0.0, 0.0),
                Some(ms_to_ns(10)),
                Some(ms_to_ns(2)),
                false,
            )
            .expect("push");
        let report = assembler
            .push_buffer(
                &stereo(2, 0.0, 0.0),
                Some(ms_to_ns(5)),
                Some(ms_to_ns(2)),
                false,
            )
            .expect("push");

        assert!(report.discontinuity);
        assert!(report.non_monotonic);
        assert_eq!(assembler.timeline().non_monotonic, 1);
    }

    #[test]
    fn non_finite_frames_are_reported_by_dsp() {
        let mut assembler = BlockAssembler::new(AssemblerConfig {
            target_frames: 2,
            ..config()
        })
        .expect("valid config");
        assembler
            .push_buffer(
                &[0.5, 0.5, f32::NAN, 0.0, 0.5, 0.5],
                Some(0),
                Some(ms_to_ns(3)),
                false,
            )
            .expect("push");
        assembler.finish(Some(ms_to_ns(3))).expect("finish");

        assert_eq!(assembler.blocks().len(), 2);
        assert_eq!(assembler.blocks()[0].features.invalid_frames, 1);
        assert_eq!(assembler.blocks()[0].features.valid_frames, 1);
        assert!(assembler.blocks()[0].features.rms.is_finite());
        assert!(assembler.blocks()[0].features.peak.is_finite());
        assert_eq!(assembler.stats().invalid_frames, 1);
    }

    #[test]
    fn reset_clears_pending_frames_and_counts_discard() {
        let mut assembler = BlockAssembler::new(config()).expect("valid config");
        assembler
            .push_buffer(&stereo(3, 0.25, 0.25), Some(0), Some(ms_to_ns(3)), false)
            .expect("push");
        assembler.reset();
        assert!(assembler.blocks().is_empty());
        assert_eq!(assembler.stats().manual_resets, 1);
        assert_eq!(assembler.stats().discarded_frames_on_reset, 3);

        assembler
            .push_buffer(
                &stereo(4, 0.25, 0.25),
                Some(ms_to_ns(100)),
                Some(ms_to_ns(4)),
                false,
            )
            .expect("push");
        assembler.finish(Some(ms_to_ns(104))).expect("finish");

        assert_eq!(assembler.stats().blocks, 1);
        assert_eq!(assembler.blocks()[0].start_pts_ns, Some(ms_to_ns(100)));
        assert_eq!(assembler.stats().frames_in_blocks, 4);
    }

    #[test]
    fn finish_requires_no_more_data() {
        let mut assembler = BlockAssembler::new(config()).expect("valid config");
        assembler.finish(Some(0)).expect("finish");
        let error = assembler
            .push_buffer(&stereo(1, 0.0, 0.0), Some(0), None, false)
            .expect_err("finished assembler must reject data");
        assert_eq!(error, AssemblerError::AlreadyFinished);
    }

    #[test]
    fn production_config_has_1600_target_frames() {
        let config = AssemblerConfig::default();
        assert_eq!(config.target_frames, 1600);
        assert_eq!(config.sample_rate_hz, 48_000);
        assert_eq!(config.pts_tolerance_ns, 1_000_000);
    }
}
