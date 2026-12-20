//! GStreamer fakesink dry-run backend for Stage 2.
//!
//! The pipeline decodes the single fixture once, splits the decoded stream
//! through a tee into a fakesink branch and an Appsink analysis branch, and
//! never opens a real audio device. The Appsink callback only performs bounded
//! in-memory analysis.

use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::Instant;

use gstreamer as gst;
use gstreamer::prelude::*;
use gstreamer_app::{AppSink, AppSinkCallbacks};

use crate::audio_ring::{
    AssemblerConfig, AssemblyStats, AudioBlock, SAMPLE_RATE_HZ, TimelineStats, frames_to_ns,
};
use crate::audio_tap::{AudioTapState, CaptureMetrics};

pub const PIPELINE_DESCRIPTION: &str = concat!(
    "filesrc name=source ",
    "! wavparse ",
    "! audioconvert ",
    "! audioresample ",
    "! audio/x-raw,format=F32LE,layout=interleaved,rate=48000,channels=2 ",
    "! tee name=t ",
    "t. ! queue ! fakesink name=audio_sink sync=false ",
    "t. ! queue ! appsink name=pcm_sink ",
    "caps=audio/x-raw,format=F32LE,layout=interleaved,rate=48000,channels=2 ",
    "sync=false max-buffers=16 leaky-type=none wait-on-eos=true"
);

#[derive(Debug, Clone, Default)]
pub struct SinkMetrics {
    pub dropped: u64,
    pub drop_out_of_segment_enabled: bool,
}

#[derive(Debug, Clone, Default)]
pub struct PerfMetrics {
    pub wall_ms: f64,
    pub first_buffer_ms: Option<f64>,
}

#[derive(Debug, Clone, Default)]
pub struct LifecycleMetrics {
    pub eos: bool,
    pub state_null: bool,
    pub bus_errors: Vec<String>,
    pub bus_warnings: Vec<String>,
}

#[derive(Debug, Clone)]
pub struct DryRunOutcome {
    pub pipeline_description: String,
    pub gstreamer_version: String,
    pub capture: CaptureMetrics,
    pub blocks: Vec<AudioBlock>,
    pub assembly: AssemblyStats,
    pub timeline: TimelineStats,
    pub sink: SinkMetrics,
    pub perf: PerfMetrics,
    pub lifecycle: LifecycleMetrics,
    pub caps: Option<String>,
    pub caps_valid: bool,
    pub tap_fatal_error: Option<String>,
}

pub fn run_dry(input: &Path, timeout_seconds: u64) -> Result<DryRunOutcome, String> {
    gst::init().map_err(|error| format!("failed to initialize GStreamer: {error}"))?;

    let (pipeline, appsink) = build(input)?;
    let state = Arc::new(Mutex::new(
        AudioTapState::new(AssemblerConfig::default())
            .map_err(|error| format!("failed to create audio tap: {error}"))?,
    ));
    install_callbacks(&appsink, Arc::clone(&state));

    let bus = pipeline
        .bus()
        .ok_or_else(|| "pipeline has no bus".to_string())?;
    let started_at = Instant::now();
    {
        let mut guard = state
            .lock()
            .map_err(|_| "tap state mutex is poisoned".to_string())?;
        guard.start(started_at);
    }

    if let Err(error) = pipeline.set_state(gst::State::Playing) {
        let _ = pipeline.set_state(gst::State::Null);
        return Err(format!("failed to set pipeline to PLAYING: {error}"));
    }

    let (eos, mut bus_errors, bus_warnings) = wait_for_bus(&bus, timeout_seconds);
    let sink = SinkMetrics {
        dropped: appsink.dropped(),
        drop_out_of_segment_enabled: appsink.drops_out_of_segment(),
    };
    let null_result = pipeline.set_state(gst::State::Null);
    let state_null = null_result.is_ok() && pipeline.current_state() == gst::State::Null;
    if let Err(error) = null_result {
        bus_errors.push(format!("failed to set pipeline to NULL: {error}"));
    }

    let wall_ms = started_at.elapsed().as_secs_f64() * 1000.0;
    let mut guard = state
        .lock()
        .map_err(|_| "tap state mutex is poisoned".to_string())?;
    let expected_end_ns = guard.timeline().first_pts_ns.map(|first_pts_ns| {
        first_pts_ns.saturating_add(frames_to_ns(
            guard.capture().frames as usize,
            SAMPLE_RATE_HZ,
        ))
    });
    guard.finish(expected_end_ns)?;

    let capture = guard.capture().clone();
    let blocks = guard.blocks().to_vec();
    let assembly = guard.assembly_stats().clone();
    let timeline = guard.timeline().clone();
    let caps = guard.caps().map(str::to_string);
    let caps_valid = guard.caps_valid();
    let first_buffer_ms = guard.first_buffer_ms();
    let tap_fatal_error = guard.fatal_error().map(str::to_string);

    Ok(DryRunOutcome {
        pipeline_description: PIPELINE_DESCRIPTION.to_string(),
        gstreamer_version: gst::version_string().to_string(),
        capture,
        blocks,
        assembly,
        timeline,
        sink,
        perf: PerfMetrics {
            wall_ms,
            first_buffer_ms,
        },
        lifecycle: LifecycleMetrics {
            eos,
            state_null,
            bus_errors,
            bus_warnings,
        },
        caps,
        caps_valid,
        tap_fatal_error,
    })
}

fn build(input: &Path) -> Result<(gst::Pipeline, AppSink), String> {
    let element = gst::parse::launch(PIPELINE_DESCRIPTION)
        .map_err(|error| format!("failed to build pipeline: {error}"))?;
    let pipeline = element
        .downcast::<gst::Pipeline>()
        .map_err(|_| "parsed pipeline is not a GstPipeline".to_string())?;

    let location = input
        .to_str()
        .ok_or_else(|| format!("input path is not valid UTF-8: {}", input.display()))?;
    let source = pipeline
        .by_name("source")
        .ok_or_else(|| "pipeline source element is missing".to_string())?;
    source.set_property("location", location);

    let appsink = pipeline
        .by_name("pcm_sink")
        .ok_or_else(|| "pipeline pcm_sink element is missing".to_string())?
        .downcast::<AppSink>()
        .map_err(|_| "pcm_sink is not an AppSink".to_string())?;

    let audio_sink = pipeline
        .by_name("audio_sink")
        .ok_or_else(|| "pipeline audio_sink element is missing".to_string())?;
    if audio_sink.factory().is_none() {
        return Err("pipeline audio_sink has no factory".to_string());
    }

    Ok((pipeline, appsink))
}

fn install_callbacks(appsink: &AppSink, state: Arc<Mutex<AudioTapState>>) {
    let callbacks = AppSinkCallbacks::builder()
        .new_sample(move |appsink| {
            let mut guard = match state.lock() {
                Ok(guard) => guard,
                Err(_) => return Err(gst::FlowError::Error),
            };

            if guard.fatal_error().is_some() {
                return Err(gst::FlowError::Error);
            }

            let sample = match appsink.pull_sample() {
                Ok(sample) => sample,
                Err(error) => {
                    guard.set_fatal_error(format!("failed to pull appsink sample: {error}"));
                    return Err(gst::FlowError::Error);
                }
            };

            if let Err(error) = guard.observe_sample(&sample) {
                guard.set_fatal_error(error);
                return Err(gst::FlowError::Error);
            }

            Ok(gst::FlowSuccess::Ok)
        })
        .build();

    appsink.set_callbacks(callbacks);
}

fn wait_for_bus(bus: &gst::Bus, timeout_seconds: u64) -> (bool, Vec<String>, Vec<String>) {
    let mut eos = false;
    let mut errors = Vec::new();
    let mut warnings = Vec::new();
    let timeout = gst::ClockTime::from_seconds(timeout_seconds);
    let message_types = [
        gst::MessageType::Eos,
        gst::MessageType::Error,
        gst::MessageType::Warning,
    ];

    loop {
        let Some(message) = bus.timed_pop_filtered(timeout, &message_types) else {
            errors.push(format!("bus timeout after {timeout_seconds} seconds"));
            break;
        };

        match message.view() {
            gst::MessageView::Eos(_) => {
                eos = true;
                break;
            }
            gst::MessageView::Error(error) => {
                let message = error.error();
                let debug = error
                    .debug()
                    .map(|debug| format!(" ({debug})"))
                    .unwrap_or_default();
                errors.push(format!("{message}{debug}"));
                break;
            }
            gst::MessageView::Warning(warning) => {
                let message = warning.error();
                let debug = warning
                    .debug()
                    .map(|debug| format!(" ({debug})"))
                    .unwrap_or_default();
                warnings.push(format!("{message}{debug}"));
            }
            _ => {}
        }
    }

    (eos, errors, warnings)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pipeline_uses_one_decoder_and_no_pulsesink() {
        assert!(PIPELINE_DESCRIPTION.contains("wavparse"));
        assert_eq!(PIPELINE_DESCRIPTION.matches("wavparse").count(), 1);
        assert!(PIPELINE_DESCRIPTION.contains("fakesink name=audio_sink"));
        assert!(!PIPELINE_DESCRIPTION.contains("pulsesink"));
        assert!(PIPELINE_DESCRIPTION.contains("appsink name=pcm_sink"));
        assert!(PIPELINE_DESCRIPTION.contains("format=F32LE"));
        assert!(PIPELINE_DESCRIPTION.contains("rate=48000"));
        assert!(PIPELINE_DESCRIPTION.contains("channels=2"));
        assert!(PIPELINE_DESCRIPTION.contains("tee name=t"));
    }

    #[test]
    fn dry_run_decodes_fixture_without_real_audio() {
        let input = Path::new(env!("CARGO_MANIFEST_DIR")).join("../fixtures/tone-10s.wav");
        let outcome = run_dry(&input, 30).expect("dry-run pipeline");

        assert!(outcome.caps_valid);
        assert!(outcome.lifecycle.eos);
        assert!(outcome.lifecycle.state_null);
        assert!(outcome.lifecycle.bus_errors.is_empty());
        assert_eq!(outcome.tap_fatal_error, None);
        assert_eq!(outcome.sink.dropped, 0);
        assert!(outcome.capture.buffers > 0);
        assert_eq!(outcome.capture.frames, 480_000);
        assert_eq!(outcome.capture.bytes, 3_840_000);
        assert_eq!(outcome.capture.samples, 960_000);
        assert_eq!(outcome.capture.non_finite_samples, 0);
        assert_eq!(outcome.assembly.full_blocks, 600);
        assert_eq!(outcome.assembly.partial_blocks, 0);
        assert_eq!(outcome.assembly.blocks, 600);
        assert_eq!(outcome.assembly.frames_in_blocks, 480_000);
        assert_eq!(outcome.timeline.pts_discontinuities, 0);
        assert_eq!(outcome.timeline.non_monotonic, 0);
        assert_eq!(outcome.timeline.duration_mismatches, 0);
        assert!(outcome.timeline.continuity_checked > 0);
        assert!(outcome.timeline.end_checked);
        assert!(outcome.timeline.last_buffer_end_ns.is_some());
        assert!(outcome.blocks.len() == 600);
        assert!(!outcome.blocks[0].partial);
        assert!(!outcome.blocks[599].partial);
    }
}
