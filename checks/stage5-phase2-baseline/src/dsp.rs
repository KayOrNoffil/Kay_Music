//! Core audio feature extraction for visual synchronization.
//!
//! The core accepts interleaved stereo `f32` samples and produces smoothed
//! linear-amplitude RMS and peak values in `0.0..=1.0`.
//!
//! Normalization:
//! - Downmix: `mono = (left + right) / 2`.
//! - Raw peak: `max(abs(mono))`, clamped to `1.0`.
//! - Raw RMS: `sqrt(sum(mono^2) / valid_frames)`, clamped to `1.0`.
//! - No dB conversion is applied; `0.0` is silence and `1.0` is full scale or
//!   clipped material.
//! - Attack/release smoothing uses `alpha = 1 - exp(-dt / tau)` and updates
//!   `value += alpha * (target - value)`. Attack applies when
//!   `target >= value`; release applies otherwise.
//!
//! Non-finite frames (NaN or infinity in either channel) are excluded from the
//! RMS/peak calculation and counted in `invalid_frames`. If a block contains no
//! valid frames, raw targets are zero and smoothing decays toward zero.
//!
//! Frequency bands (Butterworth 2nd order @ 48 kHz):
//! - Low:  low-pass  @ 250 Hz
//! - Mid:  high-pass @ 250 Hz → low-pass @ 4000 Hz
//! - High: high-pass @ 4000 Hz

use std::fmt;

pub const DEFAULT_SAMPLE_RATE_HZ: u32 = 48_000;
pub const DEFAULT_ATTACK_SECONDS: f32 = 0.010;
pub const DEFAULT_RELEASE_SECONDS: f32 = 0.150;

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct DspConfig {
    pub sample_rate_hz: u32,
    pub attack_seconds: f32,
    pub release_seconds: f32,
}

impl Default for DspConfig {
    fn default() -> Self {
        Self {
            sample_rate_hz: DEFAULT_SAMPLE_RATE_HZ,
            attack_seconds: DEFAULT_ATTACK_SECONDS,
            release_seconds: DEFAULT_RELEASE_SECONDS,
        }
    }
}

impl DspConfig {
    /// Validates sample rate and smoothing time constants.
    pub fn validate(self) -> Result<Self, DspError> {
        if self.sample_rate_hz == 0 {
            return Err(DspError::InvalidSampleRate);
        }
        if !self.attack_seconds.is_finite() || self.attack_seconds <= 0.0 {
            return Err(DspError::InvalidAttackSeconds);
        }
        if !self.release_seconds.is_finite() || self.release_seconds <= 0.0 {
            return Err(DspError::InvalidReleaseSeconds);
        }
        Ok(self)
    }
}

#[derive(Debug, Clone, Copy, Eq, PartialEq)]
pub enum DspError {
    InvalidSampleRate,
    InvalidAttackSeconds,
    InvalidReleaseSeconds,
    OddInterleavedSampleCount(usize),
}

impl fmt::Display for DspError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidSampleRate => formatter.write_str("sample rate must be greater than zero"),
            Self::InvalidAttackSeconds => {
                formatter.write_str("attack seconds must be finite and greater than zero")
            }
            Self::InvalidReleaseSeconds => {
                formatter.write_str("release seconds must be finite and greater than zero")
            }
            Self::OddInterleavedSampleCount(count) => write!(
                formatter,
                "interleaved sample count must be even, received {count}"
            ),
        }
    }
}

impl std::error::Error for DspError {}

/// Biquad filter coefficients (Direct Form I)
#[derive(Debug, Clone, Copy)]
pub struct BiquadCoeffs {
    pub b0: f64,
    pub b1: f64,
    pub b2: f64,
    pub a1: f64,
    pub a2: f64,
}

/// Biquad filter state (Direct Form I)
#[derive(Debug, Clone, Copy, Default)]
pub struct BiquadState {
    x1: f64,
    x2: f64,
    y1: f64,
    y2: f64,
}

impl BiquadState {
    /// Process a single sample through the biquad filter.
    /// Includes denormal protection by flushing subnormal values to zero.
    pub fn process(&mut self, input: f64, coeffs: &BiquadCoeffs) -> f64 {
        let y = coeffs.b0 * input + coeffs.b1 * self.x1 + coeffs.b2 * self.x2
            - coeffs.a1 * self.y1
            - coeffs.a2 * self.y2;

        // Denormal protection: flush subnormals to zero
        let y = if y.abs() < 1e-20 { 0.0 } else { y };

        self.x2 = self.x1;
        self.x1 = input;
        self.y2 = self.y1;
        self.y1 = y;
        y
    }

    pub fn reset(&mut self) {
        self.x1 = 0.0;
        self.x2 = 0.0;
        self.y1 = 0.0;
        self.y2 = 0.0;
    }
}

/// Generate Butterworth low-pass filter coefficients
pub fn biquad_lowpass(fc_hz: f64, sample_rate_hz: f64, q: f64) -> BiquadCoeffs {
    let w0 = 2.0 * std::f64::consts::PI * fc_hz / sample_rate_hz;
    let cos_w0 = w0.cos();
    let sin_w0 = w0.sin();
    let alpha = sin_w0 / (2.0 * q);

    let b0 = (1.0 - cos_w0) * 0.5;
    let b1 = 1.0 - cos_w0;
    let b2 = (1.0 - cos_w0) * 0.5;
    let a0 = 1.0 + alpha;
    let a1 = -2.0 * cos_w0;
    let a2 = 1.0 - alpha;

    BiquadCoeffs {
        b0: b0 / a0,
        b1: b1 / a0,
        b2: b2 / a0,
        a1: a1 / a0,
        a2: a2 / a0,
    }
}

/// Generate Butterworth high-pass filter coefficients
pub fn biquad_highpass(fc_hz: f64, sample_rate_hz: f64, q: f64) -> BiquadCoeffs {
    let w0 = 2.0 * std::f64::consts::PI * fc_hz / sample_rate_hz;
    let cos_w0 = w0.cos();
    let sin_w0 = w0.sin();
    let alpha = sin_w0 / (2.0 * q);

    let b0 = (1.0 + cos_w0) * 0.5;
    let b1 = -(1.0 + cos_w0);
    let b2 = (1.0 + cos_w0) * 0.5;
    let a0 = 1.0 + alpha;
    let a1 = -2.0 * cos_w0;
    let a2 = 1.0 - alpha;

    BiquadCoeffs {
        b0: b0 / a0,
        b1: b1 / a0,
        b2: b2 / a0,
        a1: a1 / a0,
        a2: a2 / a0,
    }
}

/// Generate Butterworth band-pass filter coefficients
pub fn biquad_bandpass(fc_hz: f64, sample_rate_hz: f64, q: f64) -> BiquadCoeffs {
    let w0 = 2.0 * std::f64::consts::PI * fc_hz / sample_rate_hz;
    let cos_w0 = w0.cos();
    let sin_w0 = w0.sin();
    let alpha = sin_w0 / (2.0 * q);

    let b0 = alpha;
    let b1 = 0.0;
    let b2 = -alpha;
    let a0 = 1.0 + alpha;
    let a1 = -2.0 * cos_w0;
    let a2 = 1.0 - alpha;

    BiquadCoeffs {
        b0: b0 / a0,
        b1: b1 / a0,
        b2: b2 / a0,
        a1: a1 / a0,
        a2: a2 / a0,
    }
}

/// Frequency band filter states for low/mid/high separation
#[derive(Debug, Clone, Default)]
struct BandFilters {
    // Low band: single low-pass
    low: BiquadState,
    // Mid band: high-pass followed by low-pass
    mid_hp: BiquadState,
    mid_lp: BiquadState,
    // High band: single high-pass
    high: BiquadState,
}

impl BandFilters {
    fn reset(&mut self) {
        self.low.reset();
        self.mid_hp.reset();
        self.mid_lp.reset();
        self.high.reset();
    }
}

/// Raw (unsmoothed) band targets for a single processed block.
#[derive(Debug, Clone, Copy, Default)]
struct RawLevels {
    rms: f64,
    peak: f64,
    low: f64,
    mid: f64,
    high: f64,
}

#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct AudioFeatures {
    pub rms: f32,
    pub peak: f32,
    pub low: f32,
    pub mid: f32,
    pub high: f32,
    pub raw_rms: f32,
    pub raw_peak: f32,
    pub raw_low: f32,
    pub raw_mid: f32,
    pub raw_high: f32,
    pub valid_frames: u64,
    pub invalid_frames: u64,
}

#[derive(Debug, Clone)]
pub struct DspCore {
    config: DspConfig,
    smoothed_rms: f64,
    smoothed_peak: f64,
    smoothed_low: f64,
    smoothed_mid: f64,
    smoothed_high: f64,
    // Filter coefficients (computed once at construction)
    low_coeffs: BiquadCoeffs,
    mid_hp_coeffs: BiquadCoeffs,
    mid_lp_coeffs: BiquadCoeffs,
    high_coeffs: BiquadCoeffs,
    // Filter states
    filters: BandFilters,
}

impl DspCore {
    pub fn new(config: DspConfig) -> Result<Self, DspError> {
        let config = config.validate()?;
        let sample_rate = config.sample_rate_hz as f64;
        const Q: f64 = 0.707; // Butterworth Q

        // Pre-compute filter coefficients
        let low_coeffs = biquad_lowpass(250.0, sample_rate, Q);
        let mid_hp_coeffs = biquad_highpass(250.0, sample_rate, Q);
        let mid_lp_coeffs = biquad_lowpass(4000.0, sample_rate, Q);
        let high_coeffs = biquad_highpass(4000.0, sample_rate, Q);

        Ok(Self {
            config,
            smoothed_rms: 0.0,
            smoothed_peak: 0.0,
            smoothed_low: 0.0,
            smoothed_mid: 0.0,
            smoothed_high: 0.0,
            low_coeffs,
            mid_hp_coeffs,
            mid_lp_coeffs,
            high_coeffs,
            filters: BandFilters::default(),
        })
    }

    pub fn config(&self) -> DspConfig {
        self.config
    }

    pub fn reset(&mut self) {
        self.smoothed_rms = 0.0;
        self.smoothed_peak = 0.0;
        self.smoothed_low = 0.0;
        self.smoothed_mid = 0.0;
        self.smoothed_high = 0.0;
        self.filters.reset();
    }

    /// Processes one interleaved stereo block and returns smoothed and raw
    /// normalized features including low/mid/high frequency bands.
    /// An odd interleaved sample count is rejected before any state is changed.
    pub fn process_stereo_interleaved(
        &mut self,
        samples: &[f32],
    ) -> Result<AudioFeatures, DspError> {
        if !samples.len().is_multiple_of(2) {
            return Err(DspError::OddInterleavedSampleCount(samples.len()));
        }

        let total_frames = samples.len() / 2;
        if total_frames == 0 {
            return Ok(self.features(RawLevels::default(), 0, 0));
        }

        let mut sum_squares = 0.0_f64;
        let mut peak_abs = 0.0_f64;
        let mut sum_squares_low = 0.0_f64;
        let mut sum_squares_mid = 0.0_f64;
        let mut sum_squares_high = 0.0_f64;
        let mut peak_low = 0.0_f64;
        let mut peak_mid = 0.0_f64;
        let mut peak_high = 0.0_f64;
        let mut valid_frames = 0_u64;
        let mut valid_low = 0_u64;
        let mut valid_mid = 0_u64;
        let mut valid_high = 0_u64;
        let mut invalid_frames = 0_u64;

        for frame in samples.chunks_exact(2) {
            let left = frame[0];
            let right = frame[1];
            if !left.is_finite() || !right.is_finite() {
                invalid_frames += 1;
                continue;
            }

            let mono = (f64::from(left) + f64::from(right)) * 0.5;
            let absolute = mono.abs();
            sum_squares += mono * mono;
            peak_abs = peak_abs.max(absolute);
            valid_frames += 1;

            // Low band: low-pass @ 250 Hz
            let low_out = self.filters.low.process(mono, &self.low_coeffs);
            let low_abs = low_out.abs();
            sum_squares_low += low_out * low_out;
            peak_low = peak_low.max(low_abs);
            valid_low += 1;

            // Mid band: high-pass @ 250 Hz → low-pass @ 4000 Hz
            let mid_hp_out = self.filters.mid_hp.process(mono, &self.mid_hp_coeffs);
            let mid_out = self.filters.mid_lp.process(mid_hp_out, &self.mid_lp_coeffs);
            let mid_abs = mid_out.abs();
            sum_squares_mid += mid_out * mid_out;
            peak_mid = peak_mid.max(mid_abs);
            valid_mid += 1;

            // High band: high-pass @ 4000 Hz
            let high_out = self.filters.high.process(mono, &self.high_coeffs);
            let high_abs = high_out.abs();
            sum_squares_high += high_out * high_out;
            peak_high = peak_high.max(high_abs);
            valid_high += 1;
        }

        let raw_rms = if valid_frames == 0 {
            0.0
        } else {
            (sum_squares / valid_frames as f64).sqrt().min(1.0)
        };
        let raw_peak = peak_abs.min(1.0);

        let raw_low = if valid_low == 0 {
            0.0
        } else {
            (sum_squares_low / valid_low as f64).sqrt().min(1.0)
        };
        let raw_mid = if valid_mid == 0 {
            0.0
        } else {
            (sum_squares_mid / valid_mid as f64).sqrt().min(1.0)
        };
        let raw_high = if valid_high == 0 {
            0.0
        } else {
            (sum_squares_high / valid_high as f64).sqrt().min(1.0)
        };

        let delta_seconds = total_frames as f64 / f64::from(self.config.sample_rate_hz);

        self.smoothed_rms = smooth(
            self.smoothed_rms,
            raw_rms,
            delta_seconds,
            f64::from(self.config.attack_seconds),
            f64::from(self.config.release_seconds),
        );
        self.smoothed_peak = smooth(
            self.smoothed_peak,
            raw_peak,
            delta_seconds,
            f64::from(self.config.attack_seconds),
            f64::from(self.config.release_seconds),
        );
        self.smoothed_low = smooth(
            self.smoothed_low,
            raw_low,
            delta_seconds,
            f64::from(self.config.attack_seconds),
            f64::from(self.config.release_seconds),
        );
        self.smoothed_mid = smooth(
            self.smoothed_mid,
            raw_mid,
            delta_seconds,
            f64::from(self.config.attack_seconds),
            f64::from(self.config.release_seconds),
        );
        self.smoothed_high = smooth(
            self.smoothed_high,
            raw_high,
            delta_seconds,
            f64::from(self.config.attack_seconds),
            f64::from(self.config.release_seconds),
        );

        Ok(self.features(
            RawLevels {
                rms: raw_rms,
                peak: raw_peak,
                low: raw_low,
                mid: raw_mid,
                high: raw_high,
            },
            valid_frames,
            invalid_frames,
        ))
    }

    fn features(&self, raw: RawLevels, valid_frames: u64, invalid_frames: u64) -> AudioFeatures {
        AudioFeatures {
            rms: self.smoothed_rms as f32,
            peak: self.smoothed_peak as f32,
            low: self.smoothed_low as f32,
            mid: self.smoothed_mid as f32,
            high: self.smoothed_high as f32,
            raw_rms: raw.rms as f32,
            raw_peak: raw.peak as f32,
            raw_low: raw.low as f32,
            raw_mid: raw.mid as f32,
            raw_high: raw.high as f32,
            valid_frames,
            invalid_frames,
        }
    }
}

fn smooth(current: f64, target: f64, delta_seconds: f64, attack: f64, release: f64) -> f64 {
    if delta_seconds <= 0.0 {
        return current;
    }

    let time_constant = if target >= current { attack } else { release };
    let alpha = 1.0 - (-delta_seconds / time_constant).exp();
    (current + alpha * (target - current)).clamp(0.0, 1.0)
}

#[cfg(test)]
mod tests {
    use super::*;

    const EPSILON: f32 = 1e-4;

    fn assert_close(actual: f32, expected: f32, tolerance: f32) {
        assert!(
            (actual - expected).abs() <= tolerance,
            "expected {expected}, got {actual} (tolerance {tolerance})"
        );
    }

    fn sine_stereo(
        amplitude: f32,
        frequency_hz: f64,
        sample_rate_hz: u32,
        frames: usize,
    ) -> Vec<f32> {
        let mut samples = Vec::with_capacity(frames * 2);
        for index in 0..frames {
            let phase =
                std::f64::consts::TAU * frequency_hz * index as f64 / f64::from(sample_rate_hz);
            let sample = (phase.sin() * f64::from(amplitude)) as f32;
            samples.push(sample);
            samples.push(sample);
        }
        samples
    }

    #[test]
    fn silence_produces_zero_features() {
        let mut core = DspCore::new(DspConfig::default()).expect("valid config");
        let features = core
            .process_stereo_interleaved(&vec![0.0; 2_048])
            .expect("valid block");

        assert_close(features.rms, 0.0, EPSILON);
        assert_close(features.peak, 0.0, EPSILON);
        assert_close(features.low, 0.0, EPSILON);
        assert_close(features.mid, 0.0, EPSILON);
        assert_close(features.high, 0.0, EPSILON);
        assert_close(features.raw_rms, 0.0, EPSILON);
        assert_close(features.raw_peak, 0.0, EPSILON);
        assert_close(features.raw_low, 0.0, EPSILON);
        assert_close(features.raw_mid, 0.0, EPSILON);
        assert_close(features.raw_high, 0.0, EPSILON);
        assert_eq!(features.valid_frames, 1_024);
        assert_eq!(features.invalid_frames, 0);
    }

    #[test]
    fn sine_wave_has_expected_rms_and_peak() {
        let config = DspConfig::default();
        let mut core = DspCore::new(config).expect("valid config");
        let samples = sine_stereo(0.5, 1_000.0, config.sample_rate_hz, 48_000);
        let features = core
            .process_stereo_interleaved(&samples)
            .expect("valid block");

        let expected_rms = 0.5 / 2.0_f32.sqrt();
        assert_close(features.raw_rms, expected_rms, EPSILON);
        assert_close(features.raw_peak, 0.5, EPSILON);
        assert_close(features.rms, expected_rms, 1e-3);
        assert_close(features.peak, 0.5, 1e-3);
        assert_eq!(features.valid_frames, 48_000);
        assert_eq!(features.invalid_frames, 0);
    }

    #[test]
    fn clipping_is_normalized_to_one() {
        let mut core = DspCore::new(DspConfig::default()).expect("valid config");
        let features = core
            .process_stereo_interleaved(&vec![2.0; 96_000])
            .expect("valid block");

        assert_close(features.raw_rms, 1.0, EPSILON);
        assert_close(features.raw_peak, 1.0, EPSILON);
        assert_close(features.rms, 1.0, 1e-3);
        assert_close(features.peak, 1.0, 1e-3);
        assert_eq!(features.invalid_frames, 0);
    }

    #[test]
    fn nan_frames_are_excluded_and_do_not_poison_output() {
        let mut core = DspCore::new(DspConfig::default()).expect("valid config");
        let features = core
            .process_stereo_interleaved(&[f32::NAN, 0.0, 0.5, 0.5])
            .expect("valid block");

        assert_eq!(features.valid_frames, 1);
        assert_eq!(features.invalid_frames, 1);
        assert_close(features.raw_rms, 0.5, EPSILON);
        assert_close(features.raw_peak, 0.5, EPSILON);
        assert!(features.rms.is_finite());
        assert!(features.peak.is_finite());
    }

    #[test]
    fn infinity_frames_are_excluded_and_do_not_poison_output() {
        let mut core = DspCore::new(DspConfig::default()).expect("valid config");
        let features = core
            .process_stereo_interleaved(&[0.5, 0.5, f32::INFINITY, 0.0])
            .expect("valid block");

        assert_eq!(features.valid_frames, 1);
        assert_eq!(features.invalid_frames, 1);
        assert_close(features.raw_rms, 0.5, EPSILON);
        assert_close(features.raw_peak, 0.5, EPSILON);
        assert!(features.rms.is_finite());
        assert!(features.peak.is_finite());
    }

    #[test]
    fn anti_phase_stereo_downmixes_to_silence() {
        let mut core = DspCore::new(DspConfig::default()).expect("valid config");
        let features = core
            .process_stereo_interleaved(&[1.0, -1.0, 1.0, -1.0])
            .expect("valid block");

        assert_close(features.raw_rms, 0.0, EPSILON);
        assert_close(features.raw_peak, 0.0, EPSILON);
        assert_eq!(features.valid_frames, 2);
    }

    #[test]
    fn smoothing_attacks_and_releases() {
        let config = DspConfig {
            sample_rate_hz: 1_000,
            attack_seconds: 0.05,
            release_seconds: 0.5,
        };
        let mut core = DspCore::new(config).expect("valid config");

        let attack = core
            .process_stereo_interleaved(&[1.0; 20])
            .expect("valid block");
        assert!(attack.rms > 0.0);
        assert!(attack.rms < attack.raw_rms);

        let release = core
            .process_stereo_interleaved(&[0.0; 20])
            .expect("valid block");
        assert!(release.rms > 0.0);
        assert!(release.rms < attack.rms);
    }

    #[test]
    fn odd_interleaved_sample_count_is_rejected() {
        let mut core = DspCore::new(DspConfig::default()).expect("valid config");
        let error = core
            .process_stereo_interleaved(&[0.0; 3])
            .expect_err("odd input must fail");

        assert_eq!(error, DspError::OddInterleavedSampleCount(3));
    }

    #[test]
    fn invalid_configuration_is_rejected() {
        let invalid_rate = DspConfig {
            sample_rate_hz: 0,
            ..DspConfig::default()
        };
        assert_eq!(
            DspCore::new(invalid_rate).expect_err("zero sample rate"),
            DspError::InvalidSampleRate
        );

        let invalid_attack = DspConfig {
            attack_seconds: f32::NAN,
            ..DspConfig::default()
        };
        assert_eq!(
            DspCore::new(invalid_attack).expect_err("NaN attack"),
            DspError::InvalidAttackSeconds
        );

        let invalid_release = DspConfig {
            release_seconds: f32::INFINITY,
            ..DspConfig::default()
        };
        assert_eq!(
            DspCore::new(invalid_release).expect_err("infinite release"),
            DspError::InvalidReleaseSeconds
        );
    }

    #[test]
    fn empty_block_keeps_state_and_returns_zero_raw_targets() {
        let mut core = DspCore::new(DspConfig::default()).expect("valid config");
        let features = core
            .process_stereo_interleaved(&[])
            .expect("empty block is valid");

        assert_close(features.rms, 0.0, EPSILON);
        assert_close(features.peak, 0.0, EPSILON);
        assert_close(features.raw_rms, 0.0, EPSILON);
        assert_close(features.raw_peak, 0.0, EPSILON);
        assert_eq!(features.valid_frames, 0);
        assert_eq!(features.invalid_frames, 0);
    }

    // Frequency band selectivity tests.
    //
    // Each band uses a single 2nd-order Butterworth section (Mid is a
    // high-pass/low-pass cascade at 250/4000 Hz), i.e. a -12 dB/octave slope.
    // Cross-band leakage one octave away from a crossover is therefore
    // expected (~-16 dB); the assertions below reflect the actual filter
    // topology instead of assuming brick-wall separation.

    #[test]
    fn low_band_responds_to_100hz() {
        let mut core = DspCore::new(DspConfig::default()).expect("valid config");
        let samples = sine_stereo(1.0, 100.0, 48_000, 48_000);
        let features = core
            .process_stereo_interleaved(&samples)
            .expect("valid block");

        // Low band should pass 100 Hz, mid/high should attenuate.
        assert!(
            features.low > 0.3,
            "low band should pass 100 Hz: got {}",
            features.low
        );
        assert!(
            features.mid < features.low * 0.25,
            "mid should attenuate 100 Hz: mid={} low={}",
            features.mid,
            features.low
        );
        assert!(
            features.high < features.low * 0.01,
            "high should attenuate 100 Hz: high={} low={}",
            features.high,
            features.low
        );
    }

    #[test]
    fn mid_band_responds_to_1khz() {
        let mut core = DspCore::new(DspConfig::default()).expect("valid config");
        let samples = sine_stereo(1.0, 1_000.0, 48_000, 48_000);
        let features = core
            .process_stereo_interleaved(&samples)
            .expect("valid block");

        // Mid band should pass 1 kHz
        assert!(
            features.mid > 0.3,
            "mid band should pass 1 kHz: got {}",
            features.mid
        );
        assert!(
            features.low < features.mid * 0.1,
            "low should attenuate 1 kHz: low={} mid={}",
            features.low,
            features.mid
        );
        assert!(
            features.high < features.mid * 0.1,
            "high should attenuate 1 kHz: high={} mid={}",
            features.high,
            features.mid
        );
    }

    #[test]
    fn high_band_responds_to_10khz() {
        let mut core = DspCore::new(DspConfig::default()).expect("valid config");
        let samples = sine_stereo(1.0, 10_000.0, 48_000, 48_000);
        let features = core
            .process_stereo_interleaved(&samples)
            .expect("valid block");

        // High band should pass 10 kHz
        assert!(
            features.high > 0.3,
            "high band should pass 10 kHz: got {}",
            features.high
        );
        assert!(
            features.low < features.high * 0.01,
            "low should attenuate 10 kHz: low={} high={}",
            features.low,
            features.high
        );
        assert!(
            features.mid < features.high * 0.25,
            "mid should attenuate 10 kHz: mid={} high={}",
            features.mid,
            features.high
        );
    }

    #[test]
    fn filter_state_reset_works() {
        let mut core = DspCore::new(DspConfig::default()).expect("valid config");
        // Process some signal
        let samples = sine_stereo(1.0, 1_000.0, 48_000, 48_000);
        core.process_stereo_interleaved(&samples)
            .expect("valid block");

        // Reset
        core.reset();

        // Silence should produce zeros
        let silence = vec![0.0; 2_048];
        let features = core
            .process_stereo_interleaved(&silence)
            .expect("valid block");

        assert_close(features.rms, 0.0, 1e-3);
        assert_close(features.peak, 0.0, 1e-3);
        assert_close(features.low, 0.0, 1e-3);
        assert_close(features.mid, 0.0, 1e-3);
        assert_close(features.high, 0.0, 1e-3);
    }

    #[test]
    fn denormal_protection_does_not_affect_normal_signal() {
        let mut core = DspCore::new(DspConfig::default()).expect("valid config");
        // Normal signal well above denormal range
        let samples = sine_stereo(1e-10, 1_000.0, 48_000, 48_000);
        let features = core
            .process_stereo_interleaved(&samples)
            .expect("valid block");

        // Should still compute finite values (though very small)
        assert!(features.rms.is_finite());
        assert!(features.peak.is_finite());
        assert!(features.low.is_finite());
        assert!(features.mid.is_finite());
        assert!(features.high.is_finite());
    }

    #[test]
    fn long_sequence_stability() {
        let mut core = DspCore::new(DspConfig::default()).expect("valid config");
        let samples = sine_stereo(0.5, 1_000.0, 48_000, 1600);

        // Process many blocks
        for _ in 0..1000 {
            let features = core
                .process_stereo_interleaved(&samples)
                .expect("valid block");
            assert!(features.rms.is_finite());
            assert!(features.peak.is_finite());
            assert!(features.low.is_finite());
            assert!(features.mid.is_finite());
            assert!(features.high.is_finite());
        }
    }
}
