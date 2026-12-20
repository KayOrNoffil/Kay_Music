use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use kay_shell_lib::audio_frame::{AudioFrame, AudioFrameSource, PlaybackStatus};
use kay_shell_lib::emitter::EventSink;
use kay_shell_lib::gst_pipeline::{AudioSinkKind, GstPipeline};
use kay_shell_lib::playback_service::{PipelineFactory, PlaybackService};

#[derive(Clone)]
struct CaptureSink {
    frames: Arc<Mutex<Vec<AudioFrame>>>,
}

type ServiceHarness = (
    PlaybackService,
    Arc<Mutex<Vec<AudioFrame>>>,
    Arc<Mutex<Vec<PlaybackStatus>>>,
);

impl EventSink for CaptureSink {
    fn emit_frame(&self, frame: &AudioFrame) {
        self.frames
            .lock()
            .expect("frames lock")
            .push(frame.clone());
    }

    fn emit_status(&self, _status: &PlaybackStatus) {}
}

fn fixture() -> Option<PathBuf> {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../fixtures/tone-10s.wav");
    path.is_file().then_some(path)
}

fn fixture_uri() -> String {
    fixture()
        .expect("fixture exists")
        .to_string_lossy()
        .into_owned()
}

fn spawn_service() -> ServiceHarness {
    let frames = Arc::new(Mutex::new(Vec::new()));
    let statuses = Arc::new(Mutex::new(Vec::new()));

    let factory_frames = Arc::clone(&frames);
    let factory: PipelineFactory = Box::new(move |path, load_id, track_path| {
        GstPipeline::new_with_sink_identified(
            path,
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

    (service, frames, statuses)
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

fn frame_count(frames: &Arc<Mutex<Vec<AudioFrame>>>) -> usize {
    frames.lock().expect("frames lock").len()
}

#[test]
fn load_pause_resume_seek_volume_and_stop() {
    if fixture().is_none() {
        return;
    }
    let (service, frames, statuses) = spawn_service();

    let loaded = service.load(&fixture_uri()).expect("load fixture");
    assert!(loaded.source == AudioFrameSource::Live);
    assert_eq!(loaded.volume, Some(1.0));
    assert!(loaded.load_id > 0, "load attempt must carry an id");
    assert_eq!(loaded.track_path.as_deref(), Some(fixture_uri().as_str()));

    let prerolled = wait_until(Duration::from_secs(5), || {
        let status = service.status();
        frame_count(&frames) >= 5 && status.duration_ms == Some(10_000)
    });
    assert!(
        prerolled,
        "pipeline did not preroll: {:?}",
        service.status()
    );

    let paused = service.pause().expect("pause");
    assert!(!paused.running);
    assert!(paused.position_ms.is_some(), "pause kept position");

    let paused_frames = frame_count(&frames);
    std::thread::sleep(Duration::from_millis(150));
    assert_eq!(
        frame_count(&frames),
        paused_frames,
        "no frames should be emitted while paused"
    );

    let resumed = service.resume().expect("resume");
    assert!(resumed.running);

    let sought = service.seek(2_000).expect("seek");
    assert_eq!(sought.position_ms, Some(2_000));
    assert!(sought.running, "seek while playing must remain running");
    {
        let events = statuses.lock().expect("statuses lock").clone();
        assert!(
            events
                .iter()
                .any(|event| event.running && event.position_ms == Some(2_000)),
            "playing seek did not publish its running position"
        );
    }
    let playing_seek_frames = frame_count(&frames);
    assert!(
        wait_until(Duration::from_secs(2), || {
            frame_count(&frames) > playing_seek_frames
        }),
        "frames must continue after a playing seek: {:?}",
        service.status()
    );

    let volume = service.set_volume(0.25).expect("set volume");
    assert_eq!(volume.volume, Some(0.25));

    let stopped = service.stop().expect("stop");
    assert!(!stopped.running);
    assert_eq!(stopped.position_ms, Some(0));
    assert_eq!(stopped.duration_ms, Some(10_000));
    assert_eq!(stopped.volume, Some(0.25));

    let stopped_frames = frame_count(&frames);
    std::thread::sleep(Duration::from_millis(150));
    assert_eq!(
        frame_count(&frames),
        stopped_frames,
        "no stale frames after stop"
    );

    let events = statuses.lock().expect("statuses lock").clone();
    assert!(!events.is_empty(), "service emitted status events");
    assert!(!events.last().expect("last event").running);
    assert!(
        events.iter().all(|event| event.load_id == loaded.load_id),
        "every status must carry the load identity: {events:?}"
    );
    assert!(
        frames
            .lock()
            .expect("frames lock")
            .iter()
            .all(|frame| frame.load_id == loaded.load_id
                && frame.track_path.as_deref() == Some(fixture_uri().as_str())),
        "every frame must carry the load identity"
    );

    service.shutdown();
}

#[test]
fn seek_while_paused_preserves_paused_state() {
    if fixture().is_none() {
        return;
    }
    let (service, frames, statuses) = spawn_service();

    service.load(&fixture_uri()).expect("load fixture");
    let prerolled = wait_until(Duration::from_secs(5), || {
        frame_count(&frames) >= 5 && service.status().duration_ms == Some(10_000)
    });
    assert!(
        prerolled,
        "pipeline did not preroll: {:?}",
        service.status()
    );

    let paused = service.pause().expect("pause");
    assert!(!paused.running);
    let paused_frames = frame_count(&frames);
    std::thread::sleep(Duration::from_millis(150));
    assert_eq!(
        frame_count(&frames),
        paused_frames,
        "no frames should be emitted while paused"
    );

    let sought = service.seek(4_000).expect("seek while paused");
    assert!(!sought.running, "paused seek must not resume playback");
    assert_eq!(sought.position_ms, Some(4_000));

    std::thread::sleep(Duration::from_millis(150));
    assert_eq!(
        frame_count(&frames),
        paused_frames,
        "paused seek must not emit frames"
    );

    let events = statuses.lock().expect("statuses lock").clone();
    assert!(
        events
            .iter()
            .any(|event| !event.running && event.position_ms == Some(4_000)),
        "paused seek did not publish its paused position"
    );

    let resumed = service.resume().expect("resume after paused seek");
    assert!(resumed.running, "resume must start playback");
    let before_resume_frames = frame_count(&frames);
    assert!(
        wait_until(Duration::from_secs(2), || {
            frame_count(&frames) > before_resume_frames
        }),
        "frames must resume after a paused seek: {:?}",
        service.status()
    );

    service.shutdown();
}

#[test]
fn eos_finalizes_at_duration_and_releases_pipeline() {
    if fixture().is_none() {
        return;
    }
    let (service, frames, statuses) = spawn_service();
    service.load(&fixture_uri()).expect("load fixture");

    assert!(
        wait_until(Duration::from_secs(5), || {
            frame_count(&frames) >= 3 && service.status().duration_ms == Some(10_000)
        }),
        "preroll failed: {:?}",
        service.status()
    );

    service.seek(9_700).expect("seek near end");

    let ended = wait_until(Duration::from_secs(5), || {
        !service.status().running && service.status().position_ms == Some(10_000)
    });
    let status = service.status();
    assert!(ended, "EOS was not observed: {status:?}");
    assert_eq!(status.error, None);
    assert_eq!(status.duration_ms, Some(10_000));
    assert_eq!(status.position_ms, Some(10_000));
    assert!(service.pause().is_err(), "pipeline released after EOS");

    let eos_frames = frame_count(&frames);
    std::thread::sleep(Duration::from_millis(150));
    assert_eq!(
        frame_count(&frames),
        eos_frames,
        "no frames after EOS teardown"
    );

    let events = statuses.lock().expect("statuses lock").clone();
    let final_status = events.last().expect("final status event");
    assert!(!final_status.running);
    assert_eq!(final_status.position_ms, Some(10_000));
    assert_eq!(final_status.error, None);

    service.shutdown();
}

#[test]
fn invalid_path_reports_error_without_opening_pipeline() {
    let (service, frames, statuses) = spawn_service();
    let error = service
        .load("/definitely/not/a/real/file.wav")
        .expect_err("missing file must fail");
    assert!(error.contains("file not found"), "error was {error}");
    assert_eq!(frame_count(&frames), 0);

    let status = service.status();
    assert!(!status.running);
    assert!(
        status
            .error
            .as_deref()
            .is_some_and(|value| { value.contains("file not found") })
    );
    assert!(status.load_id > 0, "failed attempt keeps its own load id");
    assert_eq!(
        status.track_path.as_deref(),
        Some("/definitely/not/a/real/file.wav")
    );

    let events = statuses.lock().expect("statuses lock").clone();
    let failed = events
        .iter()
        .find(|event| event.error.is_some())
        .expect("failed load published an error status");
    assert_eq!(failed.load_id, status.load_id);
    assert_eq!(failed.track_path, status.track_path);
    service.shutdown();
}

#[test]
fn repeated_load_of_same_file_gets_new_identity_and_old_frames_stay_tagged() {
    if fixture().is_none() {
        return;
    }
    let (service, frames, statuses) = spawn_service();
    let first = service.load(&fixture_uri()).expect("load first");
    assert!(
        wait_until(Duration::from_secs(5), || frame_count(&frames) >= 2),
        "first load did not emit frames"
    );

    let second = service.load(&fixture_uri()).expect("load second");
    assert!(second.load_id > first.load_id);
    let second_id = second.load_id;
    assert!(
        wait_until(Duration::from_secs(5), || {
            frames
                .lock()
                .expect("frames lock")
                .iter()
                .any(|frame| frame.load_id == second_id)
        }),
        "second load did not emit frames with its new id: {:?}",
        service.status()
    );

    let frames = frames.lock().expect("frames lock").clone();
    assert!(
        frames.iter().any(|frame| frame.load_id == first.load_id),
        "first load frames keep the first id"
    );
    assert!(
        frames.iter().any(|frame| frame.load_id == second.load_id),
        "second load frames carry the new id"
    );
    assert!(
        frames
            .iter()
            .all(|frame| frame.load_id == first.load_id || frame.load_id == second.load_id),
        "no frame may carry an unrelated id"
    );
    let events = statuses.lock().expect("statuses lock").clone();
    assert!(events.iter().any(|event| event.load_id == first.load_id));
    assert!(events.iter().any(|event| event.load_id == second.load_id));
    service.shutdown();
}

#[test]
fn superseded_load_is_rejected_without_publishing_or_replacing_newer_load() {
    if fixture().is_none() {
        return;
    }
    let (service, frames, statuses) = spawn_service();
    let older_id = service.reserve_load_id();
    let newer_id = service.reserve_load_id();
    assert!(newer_id > older_id);

    let error = service
        .load_with_id(older_id, &fixture_uri())
        .expect_err("older request must be superseded");
    assert!(error.contains("superseded"), "error was {error}");
    assert!(
        statuses.lock().expect("statuses lock").is_empty(),
        "a superseded attempt must not publish a status/error"
    );
    assert_eq!(frame_count(&frames), 0);
    assert_eq!(service.status().load_id, 0);

    let loaded = service
        .load_with_id(newer_id, &fixture_uri())
        .expect("newest request loads");
    assert_eq!(loaded.load_id, newer_id);
    assert_eq!(loaded.track_path.as_deref(), Some(fixture_uri().as_str()));
    assert!(
        wait_until(Duration::from_secs(5), || {
            frames
                .lock()
                .expect("frames lock")
                .iter()
                .any(|frame| frame.load_id == newer_id)
        }),
        "newer load did not emit its own frames"
    );
    let events = statuses.lock().expect("statuses lock").clone();
    assert!(events.iter().all(|event| event.load_id == newer_id));
    service.shutdown();
}

#[test]
fn failed_load_error_is_attributed_to_failed_attempt_not_previous_track() {
    if fixture().is_none() {
        return;
    }
    let (service, _frames, statuses) = spawn_service();
    let loaded = service.load(&fixture_uri()).expect("load fixture");
    assert!(
        wait_until(Duration::from_secs(5), || {
            service.status().duration_ms == Some(10_000)
        }),
        "fixture did not preroll"
    );

    let failed_id = service.reserve_load_id();
    let error = service
        .load_with_id(failed_id, "/missing/next-track.wav")
        .expect_err("missing file must fail");
    assert!(error.contains("file not found"));

    let status = service.status();
    assert_eq!(status.load_id, failed_id);
    assert_ne!(status.load_id, loaded.load_id);
    assert_eq!(
        status.track_path.as_deref(),
        Some("/missing/next-track.wav")
    );
    assert_eq!(status.duration_ms, None, "must not inherit previous duration");
    assert_eq!(status.error.as_deref(), Some(error.as_str()));

    let events = statuses.lock().expect("statuses lock").clone();
    let last = events.last().expect("failed status emitted");
    assert_eq!(last.load_id, failed_id);
    assert_eq!(last.error.as_deref(), Some(error.as_str()));
    assert!(
        events
            .iter()
            .filter(|event| event.error.is_some())
            .all(|event| event.load_id == failed_id),
        "no stale error may be tagged with another load"
    );
    service.shutdown();
}
