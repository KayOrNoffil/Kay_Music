use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

use gstreamer as gst;
use gstreamer::prelude::*;
use gstreamer_app::AppSink;

use crate::block_assembler::TimelineStats;
use crate::emitter::{EmitterHandle, EventSink, LogEventSink, start_emitter};
use crate::gst_tap::{GstTap, GstTapConfig, TapMetrics};
use crate::playback_source::{PlaybackSource, redact_urls};
use crate::visual_stream_diag::{
    VisualAppSinkConfig, VisualQueueConfig, VisualQueueLevels, VisualStageSnapshot,
    VisualStreamTelemetry, VisualTapSnapshot,
};

/// Path to the CA bundle shipped with the installed GStreamer runtime.
fn gstreamer_ca_file() -> Option<PathBuf> {
    ["GSTREAMER_1_0_ROOT_MSVC_X86_64", "GSTREAMER_1_0_ROOT_X86_64"]
        .into_iter()
        .filter_map(|name| std::env::var_os(name))
        .map(|root| {
            PathBuf::from(root)
                .join("etc")
                .join("ssl")
                .join("certs")
                .join("ca-certificates.crt")
        })
        .find(|path| path.is_file())
}

/// Which audio output branch the pipeline should use.
#[derive(Debug, Clone, Copy, Eq, PartialEq)]
pub enum AudioSinkKind {
    /// Real system audio output (autoaudiosink fallback chain).
    Real,
    /// `fakesink` dry-run: no clock, decodes at full speed.
    Fake,
    /// `fakesink` with `sync=true`: clock-paced without an audio device.
    /// Used by deterministic playback-service tests.
    FakeRealtime,
}

/// Non-fatal/non-blocking messages observed on the pipeline bus.
#[derive(Debug, Clone, Eq, PartialEq)]
pub enum BusEvent {
    Eos,
    Error(String),
    Warning(String),
}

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
pub struct PipelineOutcome {
    pub pipeline_description: String,
    pub gstreamer_version: String,
    pub sink_name: String,
    pub dry_run: bool,
    pub perf: PerfMetrics,
    pub lifecycle: LifecycleMetrics,
    pub sink: SinkMetrics,
    pub caps: Option<String>,
    pub caps_valid: bool,
    pub tap: TapMetrics,
    pub timeline: TimelineStats,
    pub missing_plugins: Vec<String>,
    pub fatal_error: Option<String>,
}

/// Snapshot of the read-only visual-branch instrumentation. Every stage is
/// measured independently; a missing `try_send` is not treated as a queue
/// drop.
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VisualStreamSnapshot {
    pub queue: VisualQueueConfig,
    pub queue_levels: VisualQueueLevels,
    pub queue_leaked_buffers_estimate: u64,
    pub queue_overrun_events: u64,
    pub appsink: VisualAppSinkConfig,
    pub vqueue_leaky: String,
    pub stages: VisualStageSnapshot,
    pub tap: VisualTapSnapshot,
}

pub struct GstPipeline {
    pipeline: gst::Pipeline,
    appsink: AppSink,
    vqueue: gst::Element,
    vqueue_leaky: String,
    bus: gst::Bus,
    gst_tap: GstTap,
    visual: Arc<VisualStreamTelemetry>,
    sink_name: String,
    description: String,
    dry_run: bool,
    missing_plugins: Vec<String>,
    play_started_at: Option<Instant>,
    emitter_handle: EmitterHandle,
}

impl GstPipeline {
    /// Build a pipeline that decodes `input_path` once and plays it through a
    /// real system audio sink while tapping PCM for the visualizer.
    pub fn new(input_path: &Path) -> Result<Self, String> {
        Self::new_with_sink(input_path, AudioSinkKind::Real, Box::new(LogEventSink))
    }

    /// Build the same pipeline against a `fakesink` audio branch. Used for
    /// offline dry-run validation when no audio device is available.
    pub fn new_dry_run(input_path: &Path) -> Result<Self, String> {
        Self::new_with_sink(input_path, AudioSinkKind::Fake, Box::new(LogEventSink))
    }

    /// Build a real-audio pipeline that forwards frames to the given sink.
    pub fn new_with_emitter(input_path: &Path, sink: Box<dyn EventSink>) -> Result<Self, String> {
        Self::new_with_sink(input_path, AudioSinkKind::Real, sink)
    }

    /// Build with an explicit sink kind and event destination.
    pub fn new_with_sink(
        input_path: &Path,
        sink_kind: AudioSinkKind,
        sink: Box<dyn EventSink>,
    ) -> Result<Self, String> {
        Self::new_with_sink_identified(input_path, sink_kind, sink, 0, None)
    }

    /// Build a pipeline whose frames/statuses carry the identity of the load
    /// attempt that owns it. Every LIVE frame emitted by this pipeline is
    /// stamped with `load_id` (and informational `track_path`).
    pub fn new_with_sink_identified(
        input_path: &Path,
        sink_kind: AudioSinkKind,
        sink: Box<dyn EventSink>,
        load_id: u64,
        track_path: Option<&str>,
    ) -> Result<Self, String> {
        Self::new_with_source_identified(
            &PlaybackSource::local(input_path.to_path_buf()),
            sink_kind,
            sink,
            load_id,
            track_path,
        )
    }

    /// Build a pipeline for either a local file or a validated remote URI.
    /// The decoding chain, PCM tap and audio output branches are identical.
    pub fn new_with_source_identified(
        source: &PlaybackSource,
        sink_kind: AudioSinkKind,
        sink: Box<dyn EventSink>,
        load_id: u64,
        track_path: Option<&str>,
    ) -> Result<Self, String> {
        gst::init().map_err(|e| format!("failed to initialize GStreamer: {e}"))?;

        let missing_plugins = Self::missing_plugins();
        if !missing_plugins.is_empty() {
            eprintln!(
                "[kay-pipeline] warning: missing optional decoder plugins: {}",
                missing_plugins.join(", ")
            );
        }

        let (pipeline, appsink, vqueue, sink_name, description, visual) =
            Self::build(source, sink_kind)?;
        let bus = pipeline
            .bus()
            .ok_or_else(|| "pipeline has no bus".to_string())?;

        let mut gst_tap = GstTap::new(GstTapConfig {
            // Dry-run decodes at full speed (both branches unsynced), so the
            // bounded channel must absorb the whole 10 s fixture burst without
            // dropping frames meanwhile. Real playback stays at ~30 FPS.
            channel_capacity: if sink_kind == AudioSinkKind::Fake {
                1024
            } else {
                60
            },
            load_id,
            track_path: track_path.map(str::to_string),
            ..GstTapConfig::default()
        })
        .map_err(|e| format!("failed to create GstTap: {e}"))?;
        gst_tap.install(&appsink);
        let (frame_rx, status_rx) = gst_tap.take_receivers();
        let emitter_handle = start_emitter(frame_rx, status_rx, sink);

        Ok(Self {
            pipeline,
            appsink,
            vqueue_leaky: if sink_kind == AudioSinkKind::Fake {
                "no".to_string()
            } else {
                "downstream".to_string()
            },
            vqueue,
            bus,
            gst_tap,
            visual,
            sink_name,
            description,
            dry_run: sink_kind != AudioSinkKind::Real,
            missing_plugins,
            play_started_at: None,
            emitter_handle,
        })
    }

    fn target_caps() -> gst::Caps {
        gst::Caps::builder("audio/x-raw")
            .field("format", "F32LE")
            .field("layout", "interleaved")
            .field("rate", 48000i32)
            .field("channels", 2i32)
            .build()
    }

    fn build(
        source: &PlaybackSource,
        sink_kind: AudioSinkKind,
    ) -> Result<
        (
            gst::Pipeline,
            AppSink,
            gst::Element,
            String,
            String,
            Arc<VisualStreamTelemetry>,
        ),
        String,
    > {
        let pipeline = gst::Pipeline::new();

        let src = gst::ElementFactory::make("uridecodebin")
            .name("src")
            .build()
            .map_err(|_| "failed to create uridecodebin")?;

        let convert = gst::ElementFactory::make("audioconvert")
            .build()
            .map_err(|_| "failed to create audioconvert")?;

        let resample = gst::ElementFactory::make("audioresample")
            .build()
            .map_err(|_| "failed to create audioresample")?;

        let capsfilter = gst::ElementFactory::make("capsfilter")
            .property("caps", Self::target_caps())
            .build()
            .map_err(|_| "failed to create capsfilter")?;

        let tee = gst::ElementFactory::make("tee")
            .name("t")
            .build()
            .map_err(|_| "failed to create tee")?;

        // Audio branch
        let aqueue = gst::ElementFactory::make("queue")
            .name("aq")
            .build()
            .map_err(|_| "failed to create audio queue")?;

        // Volume applies to the audible branch only; the visualizer tap stays
        // independent of user volume.
        let volume = gst::ElementFactory::make("volume")
            .name("volume")
            .property("volume", 1.0f64)
            .build()
            .map_err(|_| "failed to create volume element")?;

        let (audio_sink, sink_name) = Self::create_audio_sink(sink_kind)?;

        // Visualization branch.
        //
        // The audio sink owns the pipeline clock and paces playback. The PCM tap
        // is a second clock-synced branch after the tee, so its queue must be
        // leaky: otherwise a full queue can block the tee and keep the pipeline
        // stuck in a pending PAUSED state. The tap is designed to be
        // loss-tolerant. The appsink itself stays clock-synced so it can finish
        // a PAUSED transition; sync=false leaves it in PLAYING and stalls the
        // whole pipeline. A 5 s max-size-time bounds queued audio.
        let realtime = sink_kind != AudioSinkKind::Fake;
        let vqueue_leaky = if realtime { "downstream" } else { "no" };
        let vqueue = gst::ElementFactory::make("queue")
            .name("vq")
            .property("max-size-time", 5_000_000_000u64)
            .build()
            .map_err(|_| "failed to create visualization queue")?;
        // The visualizer branch is loss-tolerant in realtime playback. It must
        // not apply backpressure there, or a full queue can keep the pipeline
        // stuck in a pending PAUSED state and stall pause/resume. Do not make
        // the appsink unsynced in realtime: a sync=false appsink can remain in
        // PLAYING while the rest of the pipeline is paused, which leaves the
        // whole pipeline stuck. The leaky queue lets the second clock-synced
        // branch keep up without blocking the audio path; the bounded tap
        // channel still drops frames when the visualizer cannot consume them.
        // Dry-run playback keeps the queue lossless so it can capture every
        // fixture sample.
        vqueue.set_property_from_str("leaky", vqueue_leaky);

        let appsink = gstreamer_app::AppSink::builder()
            .name("pcm_sink")
            .caps(&Self::target_caps())
            .sync(realtime)
            .max_buffers(16)
            .leaky_type(gstreamer_app::AppLeakyType::None)
            .wait_on_eos(true)
            .build();

        pipeline
            .add_many([
                &src,
                &convert,
                &resample,
                &capsfilter,
                &tee,
                &aqueue,
                &volume,
                &audio_sink,
                &vqueue,
                appsink.upcast_ref(),
            ])
            .map_err(|_| "failed to add elements to pipeline")?;

        // uridecodebin exposes dynamic pads; link its audio pad to audioconvert.
        let convert_for_pad = convert.clone();
        src.connect_pad_added(move |_src, src_pad| {
            let Some(sink_pad) = convert_for_pad.static_pad("sink") else {
                return;
            };
            if sink_pad.is_linked() {
                return;
            }
            let _ = src_pad.link(&sink_pad);
        });

        // libsoup 3 ignores the deprecated ssl-ca-file and
        // ssl-use-system-ca-file properties. Provide the CA bundle through the
        // modern tls-database property instead; otherwise souphttpsrc may reject
        // valid HTTPS stream URLs (for example VK audio) during TLS verification.
        // Local file sources do not expose these properties.
        src.connect("source-setup", false, |values| {
            let Ok(source) = values[1].get::<gst::Element>() else {
                return None;
            };
            if source.find_property("tls-database").is_none() {
                return None;
            }
            let Some(ca_file) = gstreamer_ca_file() else {
                return None;
            };
            match gio::TlsFileDatabase::new(&ca_file) {
                Ok(database) => source.set_property("tls-database", database),
                Err(error) => {
                    log::warn!(
                        "failed to load GStreamer CA bundle {} for source setup: {error}",
                        ca_file.display()
                    );
                }
            }
            None
        });

        gst::Element::link_many([&convert, &resample, &capsfilter, &tee])
            .map_err(|_| "failed to link convert->resample->capsfilter->tee")?;

        gst::Element::link_many([&tee, &aqueue, &volume, &audio_sink])
            .map_err(|_| "failed to link tee->audio queue->volume->audio sink")?;

        gst::Element::link_many([&tee, &vqueue, appsink.upcast_ref()])
            .map_err(|_| "failed to link tee->vis queue->appsink")?;

        let visual = Arc::new(VisualStreamTelemetry::default());
        Self::install_visual_probes(&vqueue, &appsink, &visual);
        let overrun_visual = Arc::clone(&visual);
        let _ = vqueue.connect("overrun", false, move |_| {
            overrun_visual.observe_queue_overrun();
            None
        });

        let uri = source.gstreamer_uri()?;
        src.set_property("uri", &uri);

        let description = format!(
            "uridecodebin name=src ! audioconvert ! audioresample ! capsfilter(F32LE/48000/2) ! tee name=t ; t. ! queue name=aq ! volume name=volume ! {sink_name} name=audio_sink sync={realtime} ; t. ! queue name=vq leaky={vqueue_leaky} ! appsink name=pcm_sink sync={realtime} max-buffers=16 leaky-type=none wait-on-eos=true"
        );

        Ok((
            pipeline,
            appsink,
            vqueue,
            sink_name,
            description,
            visual,
        ))
    }

    /// Attaches read-only buffer probes to each section of the visual branch.
    /// The probes observe the streaming thread and return immediately; they do
    /// not modify buffers or flow state.
    fn install_visual_probes(
        vqueue: &gst::Element,
        appsink: &AppSink,
        visual: &Arc<VisualStreamTelemetry>,
    ) {
        let attach = |pad_name: &str, element: &gst::Element, stage: &'static str| {
            let Some(pad) = element.static_pad(pad_name) else {
                log::warn!("visual probe: missing pad {pad_name}");
                return;
            };
            let telemetry = Arc::clone(visual);
            pad.add_probe(gst::PadProbeType::BUFFER, move |_, info| {
                if let Some(buffer) = info.buffer() {
                    let now = Instant::now();
                    let pts = buffer.pts().map(|pts| pts.nseconds());
                    let bytes = buffer.size() as u64;
                    match stage {
                        "queue_input" => telemetry.observe_queue_input(now, pts, bytes),
                        "queue_output" => telemetry.observe_queue_output(now, pts, bytes),
                        "appsink_sink" => telemetry.observe_appsink_sink(now, pts, bytes),
                        _ => {}
                    }
                }
                gst::PadProbeReturn::Ok
            });
        };

        attach("sink", vqueue, "queue_input");
        attach("src", vqueue, "queue_output");
        attach("sink", appsink.upcast_ref(), "appsink_sink");
    }

    fn create_audio_sink(kind: AudioSinkKind) -> Result<(gst::Element, String), String> {
        if kind == AudioSinkKind::Fake || kind == AudioSinkKind::FakeRealtime {
            let sink = gst::ElementFactory::make("fakesink")
                .name("audio_sink")
                .property("sync", kind == AudioSinkKind::FakeRealtime)
                .build()
                .map_err(|_| "failed to create fakesink")?;
            return Ok((sink, "fakesink".to_string()));
        }

        for factory in ["autoaudiosink", "pulsesink", "pipewiresink", "alsasink"] {
            if let Ok(sink) = gst::ElementFactory::make(factory)
                .name("audio_sink")
                .property("sync", true)
                .build()
            {
                return Ok((sink, factory.to_string()));
            }
        }

        Err(
            "no suitable audio sink found (tried autoaudiosink, pulsesink, pipewiresink, alsasink)"
                .to_string(),
        )
    }

    fn missing_plugins() -> Vec<String> {
        let registry = gst::Registry::get();
        [
            "wavparse",
            "mpg123",
            "flacdec",
            "vorbisdec",
            "faad",
            "opusdec",
        ]
        .iter()
        .filter(|name| registry.find_plugin(name).is_none())
        .map(|name| name.to_string())
        .collect()
    }

    pub fn play(&mut self) -> Result<(), String> {
        self.gst_tap.mark_started();
        self.play_started_at = Some(Instant::now());
        self.pipeline
            .set_state(gst::State::Playing)
            .map(|_| ())
            .map_err(|e| format!("failed to set pipeline to PLAYING: {e}"))
    }

    pub fn pause(&self) -> Result<(), String> {
        self.pipeline
            .set_state(gst::State::Paused)
            .map(|_| ())
            .map_err(|e| format!("failed to set pipeline to PAUSED: {e}"))
    }

    pub fn stop(&mut self) -> Result<(), String> {
        self.play_started_at = None;
        self.pipeline
            .set_state(gst::State::Null)
            .map(|_| ())
            .map_err(|e| format!("failed to set pipeline to NULL: {e}"))
    }

    pub fn seek(&self, position_ns: u64) -> Result<(), String> {
        self.pipeline
            .seek_simple(
                gst::SeekFlags::FLUSH | gst::SeekFlags::KEY_UNIT,
                gst::ClockTime::from_nseconds(position_ns),
            )
            .map_err(|e| format!("seek failed: {e}"))
    }

    pub fn set_volume(&self, volume: f64) -> Result<(), String> {
        let Some(element) = self.pipeline.by_name("volume") else {
            return Err("volume element not found".to_string());
        };
        element.set_property("volume", volume.clamp(0.0, 1.0));
        Ok(())
    }

    pub fn get_position(&self) -> Option<u64> {
        self.pipeline
            .query_position::<gst::ClockTime>()
            .map(|time| time.nseconds())
    }

    pub fn get_duration(&self) -> Option<u64> {
        self.pipeline
            .query_duration::<gst::ClockTime>()
            .map(|time| time.nseconds())
    }

    pub fn volume(&self) -> Option<f32> {
        self.pipeline
            .by_name("volume")
            .map(|element| element.property::<f64>("volume") as f32)
    }

    /// Drains currently pending EOS/error/warning bus messages without
    /// blocking. The playback actor calls this on every control tick so the
    /// bus queue never grows unbounded during long playback.
    pub fn poll_bus_events(&self) -> Vec<BusEvent> {
        let mut events = Vec::new();
        loop {
            let Some(message) = self.bus.pop_filtered(&[
                gst::MessageType::Eos,
                gst::MessageType::Error,
                gst::MessageType::Warning,
            ]) else {
                break;
            };
            match message.view() {
                gst::MessageView::Eos(_) => events.push(BusEvent::Eos),
                gst::MessageView::Error(error) => {
                    let source = message
                        .src()
                        .map(|src| src.path_string().to_string())
                        .unwrap_or_else(|| "unknown".to_string());
                    events.push(BusEvent::Error(redact_urls(&format!(
                        "bus error from {source}: {} ({}) {}",
                        error.error(),
                        error.debug().unwrap_or_default(),
                        error
                            .src()
                            .map(|s| s.path_string().to_string())
                            .unwrap_or_default()
                    ))));
                }
                gst::MessageView::Warning(warning) => {
                    events.push(BusEvent::Warning(redact_urls(&format!(
                        "bus warning: {} ({})",
                        warning.error(),
                        warning.debug().unwrap_or_default()
                    ))));
                }
                _ => {}
            }
        }
        events
    }

    /// Tears the pipeline down to NULL, releases every GStreamer element and
    /// joins the emitter threads. With `discard_frames` the emitter is
    /// disabled first so no stale frames reach the UI after a user stop.
    /// Otherwise queued frames are flushed before the threads exit.
    pub fn shutdown(mut self, discard_frames: bool) -> Result<(), String> {
        if discard_frames {
            self.emitter_handle.disable();
        }
        let result = self
            .pipeline
            .set_state(gst::State::Null)
            .map(|_| ())
            .map_err(|e| format!("failed to set pipeline to NULL: {e}"));
        self.play_started_at = None;

        let Self {
            pipeline,
            appsink,
            bus,
            gst_tap,
            emitter_handle,
            ..
        } = self;
        drop(gst_tap);
        drop(appsink);
        drop(bus);
        drop(pipeline);
        emitter_handle.join();
        result
    }

    pub fn is_playing(&self) -> bool {
        // set_state() is asynchronous: right after play() the pipeline may
        // still be transitioning, so a pending PLAYING state counts as
        // playing. Otherwise the load response would report running=false
        // for a healthy pipeline and the queue would skip the track.
        self.pipeline.current_state() == gst::State::Playing
            || self.pipeline.pending_state() == gst::State::Playing
    }

    pub fn emitted_frames(&self) -> u64 {
        self.gst_tap.metrics().emitted_frames
    }

    /// Diagnostic snapshot for the visual branch. This does not change any
    /// queue/appsink setting and does not inspect Tauri delivery.
    pub fn visual_stream_snapshot(&self) -> VisualStreamSnapshot {
        let queue = VisualQueueConfig {
            max_size_buffers: self.vqueue.property::<u32>("max-size-buffers"),
            max_size_bytes: self.vqueue.property::<u32>("max-size-bytes"),
            max_size_time_ms: self.vqueue.property::<u64>("max-size-time") as f64 / 1_000_000.0,
            leaky: self.vqueue_leaky.clone(),
        };
        let levels = VisualQueueLevels {
            current_level_buffers: self.vqueue.property::<u32>("current-level-buffers"),
            current_level_bytes: self.vqueue.property::<u32>("current-level-bytes"),
            current_level_time_ms: self.vqueue.property::<u64>("current-level-time") as f64
                / 1_000_000.0,
        };
        let stages = self.visual.stages();
        let tap = self.gst_tap.metrics();
        VisualStreamSnapshot {
            queue_leaked_buffers_estimate: stages
                .queue_input
                .count
                .saturating_sub(stages.queue_output.count)
                .saturating_sub(u64::from(levels.current_level_buffers)),
            queue_overrun_events: self.visual.queue_overrun_events(),
            appsink: VisualAppSinkConfig {
                sync: self.appsink.property::<bool>("sync"),
                max_buffers: self.appsink.property::<u32>("max-buffers"),
                leaky_type: "none".to_string(),
            },
            queue,
            queue_levels: levels,
            vqueue_leaky: self.vqueue_leaky.clone(),
            stages,
            tap: VisualTapSnapshot {
                callbacks: tap.buffers,
                input_frames: tap.input_frames,
                blocks: tap.blocks,
                full_blocks: tap.full_blocks,
                partial_blocks: tap.partial_blocks,
                frames_in_blocks: tap.frames_in_blocks,
                emitted_frames: tap.emitted_frames,
                dropped_frames: tap.dropped_frames,
                first_frame_sequence: tap.first_frame_sequence,
                last_frame_sequence: tap.last_frame_sequence,
                callback_count: tap.callback_count,
                callback_mean_ms: if tap.callback_count == 0 {
                    0.0
                } else {
                    tap.callback_total_ms / tap.callback_count as f64
                },
                callback_max_ms: tap.callback_max_ms,
            },
        }
    }

    /// Flushes the tap's partial block so the final frame reaches the emitter
    /// before EOS teardown.
    pub fn finish_tap(&self) {
        self.gst_tap.finish_and_flush();
    }

    pub fn fatal_error(&self) -> Option<String> {
        self.gst_tap.fatal_error().map(|error| redact_urls(&error))
    }

    pub fn sink_name(&self) -> &str {
        &self.sink_name
    }

    pub fn is_dry_run(&self) -> bool {
        self.dry_run
    }

    fn caps_valid(caps: Option<&gst::Caps>) -> bool {
        let Some(caps) = caps else {
            return false;
        };
        caps.iter().any(|structure| {
            structure.get::<String>("format").ok().as_deref() == Some("F32LE")
                && structure.get::<String>("layout").ok().as_deref() == Some("interleaved")
                && structure.get::<i32>("rate").ok() == Some(48_000)
                && structure.get::<i32>("channels").ok() == Some(2)
        })
    }

    /// Waits for EOS (or a bus error) with an overall timeout, then tears the
    /// pipeline down to NULL and returns measured metrics.
    pub fn wait_for_eos(&self, timeout_seconds: u64) -> Result<PipelineOutcome, String> {
        let message_types = [
            gst::MessageType::Eos,
            gst::MessageType::Error,
            gst::MessageType::Warning,
        ];

        let wait_started_at = Instant::now();
        let deadline = wait_started_at + Duration::from_secs(timeout_seconds.max(1));
        let mut eos = false;
        let mut bus_errors = Vec::new();
        let mut bus_warnings = Vec::new();

        loop {
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                bus_errors.push(format!("bus timeout after {timeout_seconds} seconds"));
                break;
            }

            let timeout_ns = u64::try_from(remaining.as_nanos()).unwrap_or(u64::MAX);
            let Some(message) = self
                .bus
                .timed_pop_filtered(gst::ClockTime::from_nseconds(timeout_ns), &message_types)
            else {
                bus_errors.push(format!("bus timeout after {timeout_seconds} seconds"));
                break;
            };

            match message.view() {
                gst::MessageView::Eos(_) => {
                    eos = true;
                    break;
                }
                gst::MessageView::Error(error) => {
                    let msg = error.error();
                    let debug = error.debug().map(|d| format!(" ({d})")).unwrap_or_default();
                    bus_errors.push(redact_urls(&format!("{msg}{debug}")));
                    break;
                }
                gst::MessageView::Warning(warning) if bus_warnings.len() < 20 => {
                    let msg = warning.error();
                    let debug = warning
                        .debug()
                        .map(|d| format!(" ({d})"))
                        .unwrap_or_default();
                    bus_warnings.push(redact_urls(&format!("{msg}{debug}")));
                }
                _ => {}
            }
        }

        // Capture sink/caps state before bringing the pipeline down.
        let dropped = self.appsink.dropped();
        let drop_out_of_segment_enabled = self.appsink.drops_out_of_segment();
        let caps = self
            .appsink
            .static_pad("sink")
            .and_then(|pad| pad.current_caps());
        let caps_valid = Self::caps_valid(caps.as_ref());

        let null_result = self.pipeline.set_state(gst::State::Null);
        let state_null = null_result.is_ok() && self.pipeline.current_state() == gst::State::Null;
        if let Err(e) = null_result {
            bus_errors.push(format!("failed to set pipeline to NULL: {e}"));
        }

        // Flush any remaining partial block and close the status channel.
        self.gst_tap.finish_and_flush();

        let tap = self.gst_tap.metrics();
        let timeline = self.gst_tap.timeline();
        let first_buffer_ms = self.gst_tap.first_buffer_ms();
        let wall_ms = self
            .play_started_at
            .map(|started| started.elapsed().as_secs_f64() * 1000.0)
            .unwrap_or_else(|| wait_started_at.elapsed().as_secs_f64() * 1000.0);

        Ok(PipelineOutcome {
            pipeline_description: self.description.clone(),
            gstreamer_version: gst::version_string().to_string(),
            sink_name: self.sink_name.clone(),
            dry_run: self.dry_run,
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
            sink: SinkMetrics {
                dropped,
                drop_out_of_segment_enabled,
            },
            caps: caps.map(|caps| caps.to_string()),
            caps_valid,
            tap,
            timeline,
            missing_plugins: self.missing_plugins.clone(),
            fatal_error: self.gst_tap.fatal_error(),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn caps_validation_accepts_expected_contract() {
        let _ = gst::init();
        let caps = GstPipeline::target_caps();
        assert!(GstPipeline::caps_valid(Some(&caps)));
    }

    #[test]
    fn caps_validation_rejects_wrong_rate() {
        let _ = gst::init();
        let caps = gst::Caps::builder("audio/x-raw")
            .field("format", "F32LE")
            .field("layout", "interleaved")
            .field("rate", 44100i32)
            .field("channels", 2i32)
            .build();
        assert!(!GstPipeline::caps_valid(Some(&caps)));
        assert!(!GstPipeline::caps_valid(None));
    }

    #[test]
    fn dry_run_pipeline_captures_fixture_pcm() {
        let input = Path::new(env!("CARGO_MANIFEST_DIR")).join("../fixtures/tone-10s.wav");
        if !input.exists() {
            return;
        }

        let mut pipeline = GstPipeline::new_dry_run(&input).expect("build dry-run pipeline");
        assert_eq!(pipeline.sink_name(), "fakesink");
        pipeline.play().expect("start pipeline");

        let outcome = pipeline.wait_for_eos(30).expect("pipeline EOS");
        assert!(
            outcome.lifecycle.eos,
            "errors: {:?}",
            outcome.lifecycle.bus_errors
        );
        assert!(outcome.lifecycle.state_null);
        assert!(
            outcome.lifecycle.bus_errors.is_empty(),
            "bus errors: {:?}",
            outcome.lifecycle.bus_errors
        );
        assert_eq!(outcome.fatal_error, None);
        assert!(outcome.caps_valid, "caps: {:?}", outcome.caps);
        assert_eq!(outcome.sink.dropped, 0);
        assert_eq!(outcome.tap.input_frames, 480_000);
        assert_eq!(outcome.tap.full_blocks, 300);
        assert_eq!(outcome.tap.partial_blocks, 0);
        assert_eq!(outcome.tap.emitted_frames, 300);
        assert_eq!(outcome.tap.dropped_frames, 0);
        assert_eq!(outcome.tap.first_frame_sequence, Some(0));
        assert_eq!(outcome.tap.last_frame_sequence, Some(299));
        assert_eq!(outcome.timeline.pts_discontinuities, 0);
        assert_eq!(outcome.timeline.non_monotonic, 0);
        assert_eq!(outcome.timeline.duration_mismatches, 0);

        pipeline.shutdown(true).expect("shutdown joins emitter");
    }

    #[test]
    fn realtime_clock_and_pcm_tap_reach_eos_together() {
        let input = Path::new(env!("CARGO_MANIFEST_DIR")).join("../fixtures/tone-10s.wav");
        if !input.exists() {
            return;
        }

        let mut pipeline = GstPipeline::new_with_sink(
            &input,
            AudioSinkKind::FakeRealtime,
            Box::new(LogEventSink),
        )
        .expect("build realtime pipeline");
        pipeline.play().expect("start pipeline");

        let outcome = pipeline.wait_for_eos(30).expect("pipeline EOS");
        assert!(
            outcome.lifecycle.eos,
            "errors: {:?}",
            outcome.lifecycle.bus_errors
        );
        assert!(outcome.tap.emitted_frames > 0, "PCM tap stayed empty");

        pipeline.shutdown(true).expect("shutdown joins emitter");
    }

    #[test]
    fn pause_freezes_clock_and_resume_continues_playback() {
        let input = Path::new(env!("CARGO_MANIFEST_DIR")).join("../fixtures/tone-10s.wav");
        if !input.exists() {
            return;
        }

        let mut pipeline = GstPipeline::new_with_sink(
            &input,
            AudioSinkKind::FakeRealtime,
            Box::new(LogEventSink),
        )
        .expect("build realtime pipeline");
        pipeline.play().expect("start pipeline");
        std::thread::sleep(std::time::Duration::from_millis(1200));

        let before_pause = pipeline.get_position().expect("position before pause");
        pipeline.pause().expect("pause pipeline");
        std::thread::sleep(std::time::Duration::from_millis(700));
        let paused_a = pipeline.get_position().expect("position while paused");
        std::thread::sleep(std::time::Duration::from_millis(700));
        let paused_b = pipeline.get_position().expect("position while still paused");
        assert!(
            paused_a.abs_diff(paused_b) < 100_000_000,
            "paused position moved: {paused_a} -> {paused_b}"
        );

        pipeline.play().expect("resume pipeline");
        std::thread::sleep(std::time::Duration::from_millis(1000));
        let resumed = pipeline.get_position().expect("position after resume");
        assert!(
            resumed > paused_b + 500_000_000,
            "playback did not resume: before_pause={before_pause}, paused={paused_b}, resumed={resumed}"
        );

        pipeline.shutdown(true).expect("shutdown joins emitter");
    }

    #[test]
    fn volume_round_trips_through_pipeline() {
        let input = Path::new(env!("CARGO_MANIFEST_DIR")).join("../fixtures/tone-10s.wav");
        if !input.exists() {
            return;
        }

        let mut pipeline = GstPipeline::new_dry_run(&input).expect("build dry-run pipeline");
        assert_eq!(pipeline.volume(), Some(1.0));
        pipeline.set_volume(0.42).expect("set volume");
        let volume = pipeline.volume().expect("read volume");
        assert!((volume - 0.42).abs() < 1e-6, "volume was {volume}");
        pipeline.shutdown(true).expect("shutdown");
    }

    #[test]
    fn poll_bus_events_reports_eos() {
        let input = Path::new(env!("CARGO_MANIFEST_DIR")).join("../fixtures/tone-10s.wav");
        if !input.exists() {
            return;
        }

        let mut pipeline = GstPipeline::new_dry_run(&input).expect("build dry-run pipeline");
        pipeline.play().expect("start pipeline");

        let deadline = Instant::now() + std::time::Duration::from_secs(20);
        let mut saw_eos = false;
        let mut errors = Vec::new();
        while Instant::now() < deadline {
            for event in pipeline.poll_bus_events() {
                match event {
                    BusEvent::Eos => saw_eos = true,
                    BusEvent::Error(error) => errors.push(error),
                    BusEvent::Warning(_) => {}
                }
            }
            if saw_eos {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(5));
        }

        let shutdown = pipeline.shutdown(true);
        assert!(saw_eos, "EOS was not observed before timeout");
        assert!(errors.is_empty(), "bus errors: {errors:?}");
        shutdown.expect("shutdown");
    }
}

#[cfg(test)]
mod pending_state_tests {
    use super::*;

    /// Regression (P2 hotfix): right after play() the pipeline may still be
    /// transitioning; is_playing() must report true via the pending state,
    /// otherwise load_track returns running=false and the queue skips
    /// healthy tracks.
    #[test]
    fn is_playing_reports_pending_playing_state() {
        let input = Path::new(env!("CARGO_MANIFEST_DIR")).join("../fixtures/tone-10s.wav");
        let mut pipeline = GstPipeline::new_dry_run(&input).expect("dry-run pipeline builds");
        assert!(!pipeline.is_playing(), "not playing before play()");
        pipeline.play().expect("play()");
        assert!(
            pipeline.is_playing(),
            "pending PLAYING must count as playing right after play()"
        );
        let _ = pipeline.shutdown(true);
    }
}

#[cfg(test)]
mod ca_file_property_tests {
    use super::*;

    #[test]
    fn souphttpsrc_accepts_tls_database() {
        gst::init().expect("gstreamer init");
        let source = gst::ElementFactory::make("souphttpsrc")
            .build()
            .expect("souphttpsrc");
        let ca_file = gstreamer_ca_file().expect("gstreamer CA bundle");
        let database = gio::TlsFileDatabase::new(&ca_file).expect("GIO CA database");
        source.set_property("tls-database", database);
        assert!(
            source
                .property::<Option<gio::TlsDatabase>>("tls-database")
                .is_some(),
            "libsoup 3 must accept the modern tls-database property"
        );
    }
}
