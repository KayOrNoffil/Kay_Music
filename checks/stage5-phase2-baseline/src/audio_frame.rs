use serde::{Deserialize, Serialize};
use std::fmt;

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum AudioFrameSource {
    Demo,
    Live,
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
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PlaybackStatus {
    pub running: bool,
    pub source: AudioFrameSource,
    pub target_fps: u32,
    pub emitted_frames: u64,
    pub error: Option<String>,
    pub position_ms: Option<u64>,
    pub duration_ms: Option<u64>,
    pub volume: Option<f32>,
}

impl PlaybackStatus {
    pub fn stopped(error: Option<String>, emitted_frames: u64, source: AudioFrameSource) -> Self {
        Self {
            running: false,
            source,
            target_fps: 30,
            emitted_frames,
            error,
            position_ms: None,
            duration_ms: None,
            volume: None,
        }
    }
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

    /// Create an AudioFrame from a BlockAssembler AudioBlock
    pub fn from_block(
        block: &crate::block_assembler::AudioBlock,
        sequence: u64,
        timestamp_ms: u64,
        source: AudioFrameSource,
    ) -> Self {
        Self {
            sequence,
            timestamp_ms,
            rms: block.features.rms,
            peak: block.features.peak,
            low: block.features.low,
            mid: block.features.mid,
            high: block.features.high,
            source,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn audio_frame_serializes_with_camel_case_contract() {
        let frame = AudioFrame {
            sequence: 7,
            timestamp_ms: 1250,
            rms: 0.5,
            peak: 0.7,
            low: 0.3,
            mid: 0.4,
            high: 0.2,
            source: AudioFrameSource::Demo,
        };
        let value = serde_json::to_value(frame).expect("frame serializes");

        assert_eq!(value["sequence"], 7);
        assert_eq!(value["timestampMs"], 1250);
        assert_eq!(value["source"], "DEMO");
        assert!(value.get("rms").is_some());
        assert!(value.get("peak").is_some());
        assert!(value.get("timestamp_ms").is_none());
    }

    #[test]
    fn audio_frame_live_source_serializes_correctly() {
        let frame = AudioFrame {
            sequence: 1,
            timestamp_ms: 100,
            rms: 0.5,
            peak: 0.7,
            low: 0.3,
            mid: 0.4,
            high: 0.2,
            source: AudioFrameSource::Live,
        };
        let value = serde_json::to_value(frame).expect("frame serializes");
        assert_eq!(value["source"], "LIVE");
    }

    #[test]
    fn audio_frame_validation_rejects_non_finite_values() {
        let mut frame = AudioFrame {
            sequence: 0,
            timestamp_ms: 0,
            rms: 0.5,
            peak: 0.7,
            low: 0.3,
            mid: 0.4,
            high: 0.2,
            source: AudioFrameSource::Demo,
        };

        frame.rms = f32::NAN;
        assert_eq!(frame.validate(), Err(AudioFrameError::NonFinite("rms")));

        frame = AudioFrame {
            sequence: 0,
            timestamp_ms: 0,
            rms: 0.5,
            peak: 0.7,
            low: 0.3,
            mid: 0.4,
            high: 0.2,
            source: AudioFrameSource::Demo,
        };
        frame.peak = f32::INFINITY;
        assert_eq!(frame.validate(), Err(AudioFrameError::NonFinite("peak")));
    }

    #[test]
    fn audio_frame_validation_rejects_out_of_range_values() {
        let mut frame = AudioFrame {
            sequence: 0,
            timestamp_ms: 0,
            rms: 0.5,
            peak: 0.7,
            low: 0.3,
            mid: 0.4,
            high: 0.2,
            source: AudioFrameSource::Demo,
        };

        frame.low = -0.01;
        assert_eq!(frame.validate(), Err(AudioFrameError::OutOfRange("low")));

        frame = AudioFrame {
            sequence: 0,
            timestamp_ms: 0,
            rms: 0.5,
            peak: 0.7,
            low: 0.3,
            mid: 0.4,
            high: 0.2,
            source: AudioFrameSource::Demo,
        };
        frame.high = 1.01;
        assert_eq!(frame.validate(), Err(AudioFrameError::OutOfRange("high")));
    }

    #[test]
    fn audio_frame_from_block() {
        use crate::block_assembler::{AssemblerConfig, BlockAssembler};

        let mut assembler = BlockAssembler::new(AssemblerConfig {
            sample_rate_hz: 48_000,
            target_frames: 1600,
            pts_tolerance_ns: 1_000_000,
        })
        .expect("valid config");

        let stereo_silence = vec![0.0; 3200];
        assembler
            .push_buffer(&stereo_silence, Some(0), Some(33_333_333), false)
            .unwrap();
        assembler.finish(None).unwrap();

        let block = &assembler.blocks()[0];
        let frame = AudioFrame::from_block(block, 42, 33, AudioFrameSource::Live);

        assert_eq!(frame.sequence, 42);
        assert_eq!(frame.timestamp_ms, 33);
        assert_eq!(frame.source, AudioFrameSource::Live);
        assert!(frame.validate().is_ok());
    }
}
