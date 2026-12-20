//! Stage 5 Phase 1 end-to-end probe.
//!
//! Decodes one audio file through the single GStreamer pipeline, taps PCM via
//! appsink, and reports assembly/DSP/timeline metrics after EOS.
//!
//! Usage:
//!   cargo run --offline --release --example stage5_e2e -- <file> [--dry-run] [--timeout=<sec>]
//!
//! `--dry-run` replaces the audio sink with `fakesink` (no audio device).

use std::path::Path;
use std::time::Instant;

use kay_shell_lib::gst_pipeline::GstPipeline;

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let Some(path) = args.iter().find(|arg| !arg.starts_with("--")) else {
        eprintln!("usage: stage5_e2e <audio-file> [--dry-run] [--timeout=<seconds>]");
        std::process::exit(2);
    };
    let dry_run = args.iter().any(|arg| arg == "--dry-run");
    let timeout = args
        .iter()
        .find_map(|arg| arg.strip_prefix("--timeout="))
        .and_then(|value| value.parse::<u64>().ok())
        .unwrap_or(60);

    let started_at = Instant::now();
    let mut pipeline = match if dry_run {
        GstPipeline::new_dry_run(Path::new(path))
    } else {
        GstPipeline::new(Path::new(path))
    } {
        Ok(pipeline) => pipeline,
        Err(error) => {
            eprintln!("[stage5-e2e] FAILED to build pipeline: {error}");
            std::process::exit(1);
        }
    };

    let sink_name = pipeline.sink_name().to_string();
    eprintln!(
        "[stage5-e2e] mode={} sink={sink_name} input={path}",
        if dry_run { "dry-run" } else { "real" }
    );

    if let Err(error) = pipeline.play() {
        eprintln!("[stage5-e2e] FAILED to play: {error}");
        std::process::exit(1);
    }

    let outcome = match pipeline.wait_for_eos(timeout) {
        Ok(outcome) => outcome,
        Err(error) => {
            eprintln!("[stage5-e2e] FAILED while waiting for EOS: {error}");
            std::process::exit(1);
        }
    };

    let summary = serde_json::json!({
        "mode": if outcome.dry_run { "dry-run" } else { "real" },
        "sink": outcome.sink_name,
        "gstreamer_version": outcome.gstreamer_version,
        "pipeline": outcome.pipeline_description,
        "caps": outcome.caps,
        "caps_valid": outcome.caps_valid,
        "eos": outcome.lifecycle.eos,
        "state_null": outcome.lifecycle.state_null,
        "bus_errors": outcome.lifecycle.bus_errors,
        "bus_warnings_count": outcome.lifecycle.bus_warnings.len(),
        "bus_warnings_sample": outcome.lifecycle.bus_warnings.iter().take(5).collect::<Vec<_>>(),
        "missing_plugins": outcome.missing_plugins,
        "sink_dropped": outcome.sink.dropped,
        "drop_out_of_segment_enabled": outcome.sink.drop_out_of_segment_enabled,
        "buffers": outcome.tap.buffers,
        "input_frames": outcome.tap.input_frames,
        "blocks": outcome.tap.blocks,
        "full_blocks": outcome.tap.full_blocks,
        "partial_blocks": outcome.tap.partial_blocks,
        "frames_in_blocks": outcome.tap.frames_in_blocks,
        "invalid_frames": outcome.tap.invalid_frames,
        "emitted_frames": outcome.tap.emitted_frames,
        "dropped_frames": outcome.tap.dropped_frames,
        "first_frame_sequence": outcome.tap.first_frame_sequence,
        "last_frame_sequence": outcome.tap.last_frame_sequence,
        "timeline": {
            "buffers": outcome.timeline.buffers,
            "missing_pts": outcome.timeline.missing_pts,
            "missing_duration": outcome.timeline.missing_duration,
            "duration_mismatches": outcome.timeline.duration_mismatches,
            "non_monotonic": outcome.timeline.non_monotonic,
            "pts_discontinuities": outcome.timeline.pts_discontinuities,
            "discont_flags": outcome.timeline.discont_flags,
            "continuity_checked": outcome.timeline.continuity_checked,
            "max_continuity_error_ns": outcome.timeline.max_continuity_error_ns,
            "end_checked": outcome.timeline.end_checked,
            "end_error_ns": outcome.timeline.end_error_ns,
        },
        "wall_ms": outcome.perf.wall_ms,
        "first_buffer_ms": outcome.perf.first_buffer_ms,
        "fatal_error": outcome.fatal_error,
        "probe_wall_ms": started_at.elapsed().as_secs_f64() * 1000.0,
    });

    println!(
        "{}",
        serde_json::to_string_pretty(&summary).expect("summary serializes")
    );

    let passed = outcome.lifecycle.eos
        && outcome.lifecycle.state_null
        && outcome.lifecycle.bus_errors.is_empty()
        && outcome.caps_valid
        && outcome.fatal_error.is_none()
        && outcome.tap.input_frames > 0
        && outcome.tap.emitted_frames > 0
        && outcome.tap.dropped_frames == 0
        && outcome.sink.dropped == 0;

    if passed {
        eprintln!(
            "[stage5-e2e] PASS mode={} buffers={} frames={} blocks={} emitted={} wall={:.1}ms first_buffer={:?}ms",
            if outcome.dry_run { "dry-run" } else { "real" },
            outcome.tap.buffers,
            outcome.tap.input_frames,
            outcome.tap.blocks,
            outcome.tap.emitted_frames,
            outcome.perf.wall_ms,
            outcome.perf.first_buffer_ms,
        );
    } else {
        eprintln!(
            "[stage5-e2e] FAIL mode={} eos={} state_null={} caps_valid={} errors={:?} fatal={:?}",
            if outcome.dry_run { "dry-run" } else { "real" },
            outcome.lifecycle.eos,
            outcome.lifecycle.state_null,
            outcome.caps_valid,
            outcome.lifecycle.bus_errors,
            outcome.fatal_error,
        );
        std::process::exit(1);
    }
}
