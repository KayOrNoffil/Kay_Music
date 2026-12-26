//! VK-WEB-04: RemoteUri integration with the existing PlaybackService.
//! Deterministic tests use the local fixture inside a test factory while the
//! service/source/identity path is the real Player Core one.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use kay_shell_lib::audio_frame::{AudioFrame, AudioFrameSource, PlaybackStatus};
use kay_shell_lib::emitter::EventSink;
use kay_shell_lib::gst_pipeline::{AudioSinkKind, GstPipeline};
use kay_shell_lib::playback_service::{PipelineFactory, PlaybackService};
use kay_shell_lib::playback_source::{PlaybackSource, RemoteUriSource};
use kay_shell_lib::vk::{
    ResolvedStream, StreamFormat, parse_audio_item, remote_uri_source_from_resolved,
};
use serde_json::json;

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

fn fixture() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../fixtures/tone-10s.wav")
}

fn remote(owner: i64, audio: i64, suffix: &str) -> RemoteUriSource {
    RemoteUriSource::new(
        format!("https://psv4.vkuseraudio.ru/{suffix}/file.mp3?siren=1"),
        "vk",
        format!("{owner}:{audio}"),
        format!("vk:{owner}:{audio}"),
    )
}

fn spawn_remote_service() -> (
    PlaybackService,
    Arc<Mutex<Vec<AudioFrame>>>,
    Arc<Mutex<Vec<PlaybackStatus>>>,
    Arc<Mutex<Vec<PlaybackSource>>>,
) {
    let frames = Arc::new(Mutex::new(Vec::new()));
    let statuses = Arc::new(Mutex::new(Vec::new()));
    let sources = Arc::new(Mutex::new(Vec::new()));

    let factory_frames = Arc::clone(&frames);
    let factory_sources = Arc::clone(&sources);
    let fixture_path = fixture();
    let factory: PipelineFactory = Box::new(move |source, load_id, track_path| {
        factory_sources
            .lock()
            .expect("sources lock")
            .push(source.clone());
        // Network is exercised by the ignored live smoke test; deterministic
        // tests decode the local fixture while keeping the real service
        // identity/trackPath supplied by PlaybackService.
        GstPipeline::new_with_source_identified(
            &PlaybackSource::local(fixture_path.clone()),
            AudioSinkKind::FakeRealtime,
            Box::new(CaptureSink {
                frames: Arc::clone(&factory_frames),
            }),
            load_id,
            Some(track_path),
        )
    });

    let emitter_statuses = Arc::clone(&statuses);
    let service = PlaybackService::spawn(
        factory,
        Box::new(move |status: &PlaybackStatus| {
            emitter_statuses
                .lock()
                .expect("statuses lock")
                .push(status.clone());
        }),
    );
    (service, frames, statuses, sources)
}

fn wait_until(timeout: Duration, mut check: impl FnMut() -> bool) -> bool {
    let deadline = Instant::now() + timeout;
    while Instant::now() < deadline {
        if check() {
            return true;
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    check()
}

#[test]
fn resolved_stream_maps_to_remote_uri_source() {
    let item = json!({
        "id": 456,
        "owner_id": 123,
        "title": "Radioactive",
        "duration": 188,
        "url": "https://psv4.vkuseraudio.ru/a/b/file.mp3?siren=1"
    });
    let track = parse_audio_item(&item).expect("track");
    let resolved = ResolvedStream {
        provider_id: "vk".to_string(),
        track_id: track.id.clone(),
        uri: "https://psv4.vkuseraudio.ru/a/b/file.mp3?siren=1".to_string(),
        format: StreamFormat::Mp3,
        content_type: Some("audio/mpeg".to_string()),
        track,
    };
    let remote = remote_uri_source_from_resolved(&resolved);
    assert_eq!(remote.provider_id, "vk");
    assert_eq!(remote.track_id, "123:456");
    assert_eq!(remote.display_path, "vk:123:456");
    assert_eq!(remote.uri, resolved.uri);
    let source = PlaybackSource::remote(remote);
    assert_eq!(source.display_path(), "vk:123:456");
    assert_eq!(source.gstreamer_uri().expect("https uri"), resolved.uri);
    let debug = format!("{:?}", source);
    assert!(debug.contains("[redacted]"));
    assert!(!debug.contains("psv4"));
    assert!(!debug.contains("file.mp3"));
}

#[test]
fn remote_uri_flows_through_playback_service_and_pcm() {
    let (service, frames, statuses, sources) = spawn_remote_service();
    let load_id = service.reserve_load_id();
    let source = remote(123, 456, "a");
    let loaded = service
        .load_remote_with_id(load_id, source.clone(), None)
        .expect("load remote");
    assert_eq!(loaded.load_id, load_id);
    assert_eq!(loaded.track_path.as_deref(), Some("vk:123:456"));
    assert_eq!(loaded.source, AudioFrameSource::Live);

    assert!(
        wait_until(Duration::from_secs(5), || {
            let frames = frames.lock().expect("frames lock");
            frames.len() >= 2 && service.status().duration_ms == Some(10_000)
        }),
        "remote pipeline did not preroll: {:?}",
        service.status()
    );
    let captured = sources.lock().expect("sources lock").clone();
    assert!(
        captured
            .iter()
            .any(|captured| matches!(captured, PlaybackSource::RemoteUri(r) if r.display_path == "vk:123:456")),
        "factory must receive RemoteUri with stable display path"
    );

    let frames_snapshot = frames.lock().expect("frames lock").clone();
    assert!(
        frames_snapshot
            .iter()
            .all(|frame| frame.load_id == load_id
                && frame.track_path.as_deref() == Some("vk:123:456")),
        "PCM frames must carry remote load identity and never the signed URL"
    );

    let paused = service.pause().expect("pause");
    assert!(!paused.running);
    let count = frames.lock().expect("frames lock").len();
    std::thread::sleep(Duration::from_millis(150));
    assert_eq!(
        frames.lock().expect("frames lock").len(),
        count,
        "no frames while paused"
    );
    let resumed = service.resume().expect("resume");
    assert!(resumed.running);

    let sought = service.seek(3_000).expect("seek");
    assert_eq!(sought.position_ms, Some(3_000));
    assert!(sought.running);
    assert!(
        wait_until(Duration::from_secs(2), || {
            frames.lock().expect("frames lock").len() > count
        }),
        "frames must continue after seek"
    );

    let stopped = service.stop().expect("stop");
    assert!(!stopped.running);
    assert_eq!(stopped.position_ms, Some(0));
    let after_stop = frames.lock().expect("frames lock").len();
    std::thread::sleep(Duration::from_millis(150));
    assert_eq!(
        frames.lock().expect("frames lock").len(),
        after_stop,
        "no stale PCM after stop"
    );
    let events = statuses.lock().expect("statuses lock").clone();
    assert!(events.iter().all(|event| event.load_id == load_id));
    assert!(
        events
            .iter()
            .all(|event| event.track_path.as_deref() == Some("vk:123:456"))
    );
    service.shutdown();
}

#[test]
fn superseded_remote_load_is_rejected_without_touching_newer() {
    let (service, frames, statuses, _sources) = spawn_remote_service();
    let older = service.reserve_load_id();
    let newer = service.reserve_load_id();
    assert!(service.is_superseded(older));

    let error = service
        .load_remote_with_id(older, remote(1, 1, "old"), None)
        .expect_err("older remote load must be superseded");
    assert!(error.contains("superseded"));
    assert!(
        statuses.lock().expect("statuses lock").is_empty(),
        "superseded load must not publish a status"
    );
    assert_eq!(frames.lock().expect("frames lock").len(), 0);
    assert_eq!(service.status().load_id, 0);

    let loaded = service
        .load_remote_with_id(newer, remote(2, 2, "new"), None)
        .expect("newer remote load");
    assert_eq!(loaded.load_id, newer);
    assert_eq!(loaded.track_path.as_deref(), Some("vk:2:2"));
    assert!(
        wait_until(Duration::from_secs(5), || {
            frames
                .lock()
                .expect("frames lock")
                .iter()
                .any(|frame| frame.load_id == newer)
        }),
        "newer remote load did not emit frames"
    );
    let events = statuses.lock().expect("statuses lock").clone();
    assert!(events.iter().all(|event| event.load_id == newer));
    service.shutdown();
}

#[test]
fn rapid_remote_switch_does_not_mix_pcm_identity() {
    let (service, frames, _statuses, _sources) = spawn_remote_service();
    let first = service.reserve_load_id();
    let loaded_first = service
        .load_remote_with_id(first, remote(10, 20, "first"), None)
        .expect("load first remote");
    assert!(
        wait_until(Duration::from_secs(5), || {
            frames
                .lock()
                .expect("frames lock")
                .iter()
                .any(|frame| frame.load_id == loaded_first.load_id)
        }),
        "first remote did not emit frames"
    );

    let second = service.reserve_load_id();
    let loaded_second = service
        .load_remote_with_id(second, remote(30, 40, "second"), None)
        .expect("load second remote");
    assert!(loaded_second.load_id > loaded_first.load_id);
    assert!(
        wait_until(Duration::from_secs(5), || {
            frames
                .lock()
                .expect("frames lock")
                .iter()
                .any(|frame| frame.load_id == loaded_second.load_id)
        }),
        "second remote did not emit frames"
    );

    let frames = frames.lock().expect("frames lock").clone();
    for frame in &frames {
        if frame.load_id == loaded_first.load_id {
            assert_eq!(frame.track_path.as_deref(), Some("vk:10:20"));
        } else if frame.load_id == loaded_second.load_id {
            assert_eq!(frame.track_path.as_deref(), Some("vk:30:40"));
        } else {
            panic!("unexpected load id in frames");
        }
    }
    assert_eq!(service.status().load_id, loaded_second.load_id);
    service.shutdown();
}

#[test]
fn remote_then_local_switch_keeps_local_playback_working() {
    let (service, frames, _statuses, _sources) = spawn_remote_service();
    let remote_id = service.reserve_load_id();
    service
        .load_remote_with_id(remote_id, remote(5, 6, "remote"), None)
        .expect("load remote");
    assert!(
        wait_until(Duration::from_secs(5), || {
            frames
                .lock()
                .expect("frames lock")
                .iter()
                .any(|frame| frame.load_id == remote_id)
        }),
        "remote frames missing"
    );

    let local_uri = fixture().to_string_lossy().into_owned();
    let local_id = service.reserve_load_id();
    let local = service
        .load_with_id(local_id, &local_uri)
        .expect("load local after remote");
    assert_eq!(local.track_path.as_deref(), Some(local_uri.as_str()));
    assert!(
        wait_until(Duration::from_secs(5), || {
            frames.lock().expect("frames lock").iter().any(|frame| {
                frame.load_id == local_id && frame.track_path.as_deref() == Some(local_uri.as_str())
            })
        }),
        "local playback did not work after remote"
    );
    service.shutdown();
}

#[test]
fn remote_factory_error_is_redacted_in_status_and_error() {
    let statuses = Arc::new(Mutex::new(Vec::new()));
    let emitter_statuses = Arc::clone(&statuses);
    let factory: PipelineFactory = Box::new(|source, _load_id, _track_path| {
        let debug = format!("{source:?}");
        Err(format!(
            "simulated failed stream {debug} https://psv4.vkuseraudio.ru/secret/file.mp3?siren=1"
        ))
    });
    let service = PlaybackService::spawn(
        factory,
        Box::new(move |status: &PlaybackStatus| {
            emitter_statuses
                .lock()
                .expect("statuses lock")
                .push(status.clone());
        }),
    );
    let load_id = service.reserve_load_id();
    let error = service
        .load_remote_with_id(load_id, remote(7, 8, "redact"), None)
        .expect_err("factory error");
    assert!(!error.contains("secret"));
    assert!(!error.contains("https://"));
    assert!(error.contains("<url>"));
    let status = service.status();
    assert_eq!(status.load_id, load_id);
    assert!(!status.error.as_deref().unwrap_or("").contains("https://"));
    assert_eq!(
        status.track_path.as_deref(),
        Some("vk:7:8"),
        "status identity is the stable path, never the URL"
    );
    service.shutdown();
}
