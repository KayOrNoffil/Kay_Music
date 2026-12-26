//! VK-WEB-04 real VK smoke tests through the existing PlaybackService and
//! GstPipeline. Ignored by default; only read-only VK API calls are used.
//!
//! Run (no audible sound, fakesink realtime):
//!   cargo test --test vk_remote_playback_live -- --ignored --nocapture
//!
//! Run the audible system-output test explicitly (prints a notice first):
//!   cargo test --test vk_remote_playback_live live_vk_real_audio_sink -- --ignored --nocapture

use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use kay_shell_lib::audio_frame::{AudioFrame, AudioFrameSource, PlaybackStatus};
use kay_shell_lib::emitter::EventSink;
use kay_shell_lib::gst_pipeline::{AudioSinkKind, GstPipeline};
use kay_shell_lib::playback_service::{
    PipelineFactory, PlaybackService, RemoteRetryComplete, RemoteRetryFn,
};
use kay_shell_lib::playback_source::RemoteUriSource;
use kay_shell_lib::vk::{VkProvider, VkTrackRef, remote_uri_source_from_resolved};

#[derive(Clone)]
struct CaptureSink {
    frames: Arc<Mutex<Vec<AudioFrame>>>,
}

impl EventSink for CaptureSink {
    fn emit_frame(&self, frame: &AudioFrame) {
        self.frames.lock().expect("frames lock").push(frame.clone());
    }

    fn emit_status(&self, _status: &PlaybackStatus) {}
}

fn wait_until(timeout: Duration, mut check: impl FnMut() -> bool) -> bool {
    let deadline = Instant::now() + timeout;
    while Instant::now() < deadline {
        if check() {
            return true;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    check()
}

fn spawn_service(sink_kind: AudioSinkKind) -> (PlaybackService, Arc<Mutex<Vec<AudioFrame>>>) {
    let frames = Arc::new(Mutex::new(Vec::new()));
    let factory_frames = Arc::clone(&frames);
    let factory: PipelineFactory = Box::new(move |source, load_id, track_path| {
        GstPipeline::new_with_source_identified(
            source,
            sink_kind,
            Box::new(CaptureSink {
                frames: Arc::clone(&factory_frames),
            }),
            load_id,
            Some(track_path),
        )
    });
    let service = PlaybackService::spawn(factory, Box::new(|_status| {}));
    (service, frames)
}

async fn live_remote_track() -> (VkProvider, VkTrackRef, RemoteUriSource) {
    let provider = VkProvider::from_keyring().expect("provider from keyring");
    let page = provider
        .search("Imagine Dragons", 0)
        .await
        .expect("read-only audio.search");
    let track = page
        .tracks
        .into_iter()
        .find(|track| track.can_resolve_stream)
        .expect("search result with stream");
    let resolved = provider
        .resolve_stream(&track.track_ref)
        .await
        .expect("read-only resolve_stream");
    println!(
        "live track: id={} title={:?} artist={:?} duration={:?} format={} content_type={:?} uri_len={} uri_redacted={}",
        track.id,
        track.title,
        track.artist,
        track.duration_sec,
        resolved.format.as_str(),
        resolved.content_type,
        resolved.uri.len(),
        !format!("{resolved:?}").contains(&resolved.uri)
    );
    let remote = remote_uri_source_from_resolved(&resolved);
    (provider, track.track_ref, remote)
}

fn retry_fn(provider: &Arc<VkProvider>, track_ref: VkTrackRef) -> RemoteRetryFn {
    let provider = Arc::clone(provider);
    let handle = tokio::runtime::Handle::current();
    Arc::new(move |complete: RemoteRetryComplete| {
        let provider = Arc::clone(&provider);
        handle.spawn(async move {
            let result = provider
                .resolve_stream(&track_ref)
                .await
                .map(|resolved| remote_uri_source_from_resolved(&resolved))
                .map_err(|error| error.to_string());
            complete(result);
        });
    })
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "real VK session/network; read-only; uses realtime fakesink (no sound)"]
async fn live_vk_track_through_playback_service() {
    let (provider, track_ref, remote) = live_remote_track().await;
    let provider = Arc::new(provider);
    let display_path = remote.display_path.clone();
    let (service, frames) = spawn_service(AudioSinkKind::FakeRealtime);

    let load_id = service.reserve_load_id();
    let loaded = service
        .load_remote_with_id(load_id, remote, Some(retry_fn(&provider, track_ref)))
        .expect("load real VK stream through PlaybackService");
    assert_eq!(loaded.load_id, load_id);
    assert_eq!(loaded.track_path.as_deref(), Some(display_path.as_str()));

    assert!(
        wait_until(Duration::from_secs(25), || {
            let status = service.status();
            status.running
                && status.duration_ms.unwrap_or(0) > 0
                && frames.lock().expect("frames lock").len() >= 3
        }),
        "real VK pipeline did not preroll/play: {:?}",
        service.status()
    );
    let initial_position = service.status().position_ms.unwrap_or(0);
    assert!(
        wait_until(Duration::from_secs(6), || {
            service.status().position_ms.unwrap_or(0) > initial_position + 800
        }),
        "position did not advance: {:?}",
        service.status()
    );
    let status = service.status();
    assert!(status.duration_ms.unwrap_or(0) > 60_000);
    let frames_snapshot = frames.lock().expect("frames lock").clone();
    assert!(
        frames_snapshot.iter().any(|frame| frame.load_id == load_id
            && frame.track_path.as_deref() == Some(display_path.as_str())
            && frame.source == AudioFrameSource::Live),
        "no PCM frames with remote load identity"
    );
    assert!(
        frames_snapshot.iter().all(|frame| {
            frame.rms.is_finite()
                && frame.peak.is_finite()
                && (0.0..=1.0).contains(&frame.rms)
                && (0.0..=1.0).contains(&frame.peak)
        }),
        "PCM features must be finite/valid"
    );
    println!(
        "playing: load_id={} duration_ms={:?} position_ms={:?} frames={}",
        load_id,
        status.duration_ms,
        status.position_ms,
        frames_snapshot.len()
    );

    let paused = service.pause().expect("pause real stream");
    assert!(!paused.running);
    let paused_frames = frames.lock().expect("frames lock").len();
    std::thread::sleep(Duration::from_millis(250));
    assert_eq!(
        frames.lock().expect("frames lock").len(),
        paused_frames,
        "no frames while paused"
    );
    let resumed = service.resume().expect("resume real stream");
    assert!(resumed.running);
    assert!(
        wait_until(Duration::from_secs(5), || {
            frames.lock().expect("frames lock").len() > paused_frames
        }),
        "frames did not continue after resume"
    );

    let sought = service.seek(5_000).expect("seek real stream");
    assert_eq!(sought.position_ms, Some(5_000));
    assert!(
        wait_until(Duration::from_secs(6), || {
            let position = service.status().position_ms.unwrap_or(0);
            position >= 5_000 && position < 60_000
        }),
        "seek position did not apply: {:?}",
        service.status()
    );
    println!(
        "seek: position_ms={:?} running={}",
        service.status().position_ms,
        service.status().running
    );

    // Verify natural EOS on the real remote stream by seeking near the end.
    let duration_ms = service.status().duration_ms.unwrap_or(0);
    let near_end = duration_ms.saturating_sub(1_500);
    service
        .seek(near_end)
        .expect("seek near end of real stream");
    assert!(
        wait_until(Duration::from_secs(10), || {
            let status = service.status();
            status.ended && !status.running
        }),
        "real VK stream did not reach natural EOS: {:?}",
        service.status()
    );
    let eos_frames = frames.lock().expect("frames lock").len();
    std::thread::sleep(Duration::from_millis(250));
    assert_eq!(
        frames.lock().expect("frames lock").len(),
        eos_frames,
        "no PCM after EOS"
    );
    assert!(
        service.pause().is_err(),
        "pipeline must be released after EOS"
    );
    println!(
        "eos: ended={} position_ms={:?} duration_ms={:?}",
        service.status().ended,
        service.status().position_ms,
        service.status().duration_ms
    );

    // Local playback must keep working in the same service instance.
    let local_uri = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../fixtures/tone-10s.wav")
        .to_string_lossy()
        .into_owned();
    let local_id = service.reserve_load_id();
    service
        .load_with_id(local_id, &local_uri)
        .expect("load local fixture after VK");
    assert!(
        wait_until(Duration::from_secs(5), || {
            frames.lock().expect("frames lock").iter().any(|frame| {
                frame.load_id == local_id && frame.track_path.as_deref() == Some(local_uri.as_str())
            })
        }),
        "local playback did not work after VK"
    );
    let stopped_local = service.stop().expect("stop local");
    assert!(!stopped_local.running);
    println!("local after VK: ok");
    service.shutdown();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "real VK session/network; read-only; AUDIBLE system audio output for a few seconds"]
async fn live_vk_real_audio_sink() {
    println!(
        "AUDIBLE: playing a real VK track through the KAY GStreamer pipeline with autoaudiosink for ~6 seconds"
    );
    let (provider, track_ref, remote) = live_remote_track().await;
    let provider = Arc::new(provider);
    let display_path = remote.display_path.clone();
    let (service, frames) = spawn_service(AudioSinkKind::Real);
    let load_id = service.reserve_load_id();
    service
        .set_volume(0.2)
        .expect("set safe volume before load");
    service
        .load_remote_with_id(load_id, remote, Some(retry_fn(&provider, track_ref)))
        .expect("load real VK stream with real audio sink");
    assert!(
        wait_until(Duration::from_secs(25), || {
            let status = service.status();
            status.running
                && status.duration_ms.unwrap_or(0) > 0
                && frames.lock().expect("frames lock").len() >= 3
        }),
        "real audio pipeline did not start: {:?}",
        service.status()
    );
    let start_position = service.status().position_ms.unwrap_or(0);
    assert!(
        wait_until(Duration::from_secs(8), || {
            service.status().position_ms.unwrap_or(0) > start_position + 1_500
        }),
        "position did not advance on real audio sink: {:?}",
        service.status()
    );
    let frames_count = frames.lock().expect("frames lock").len();
    let status = service.status();
    assert!(frames_count >= 3);
    assert!(
        frames
            .lock()
            .expect("frames lock")
            .iter()
            .all(|frame| frame.load_id == load_id
                && frame.track_path.as_deref() == Some(display_path.as_str()))
    );
    println!(
        "real audio sink playing: duration_ms={:?} position_ms={:?} frames={}",
        status.duration_ms, status.position_ms, frames_count
    );
    let stopped = service.stop().expect("stop real audio");
    assert!(!stopped.running);
    service.shutdown();
    println!("real audio sink: stopped cleanly");
}
