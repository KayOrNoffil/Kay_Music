use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender, SyncSender};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use crate::audio_frame::{AudioFrameSource, PlaybackStatus};
use crate::gst_pipeline::{BusEvent, GstPipeline};

const CONTROL_TICK: Duration = Duration::from_millis(50);
const STATUS_HEARTBEAT: Duration = Duration::from_secs(1);
const DEFAULT_VOLUME: f32 = 1.0;

/// Builds a pipeline for a concrete load attempt. The identity must be handed
/// to the pipeline so its frames are stamped with the same load id.
pub type PipelineFactory =
    Box<dyn Fn(&Path, u64, &str) -> Result<GstPipeline, String> + Send + 'static>;
pub type StatusEmitter = Box<dyn Fn(&PlaybackStatus) + Send + Sync + 'static>;

enum Command {
    Load {
        load_id: u64,
        uri: String,
        reply: SyncSender<Result<PlaybackStatus, String>>,
    },
    Pause(SyncSender<Result<PlaybackStatus, String>>),
    Resume(SyncSender<Result<PlaybackStatus, String>>),
    Seek {
        position_ms: u64,
        reply: SyncSender<Result<PlaybackStatus, String>>,
    },
    SetVolume {
        volume: f32,
        reply: SyncSender<Result<PlaybackStatus, String>>,
    },
    Stop(SyncSender<Result<PlaybackStatus, String>>),
    Shutdown,
}

type Reply = SyncSender<Result<PlaybackStatus, String>>;

/// Actor-owned playback engine. Commands are serialized on a control thread
/// which owns the `GstPipeline`, polls its bus, and publishes status snapshots.
pub struct PlaybackService {
    tx: Sender<Command>,
    join: Mutex<Option<JoinHandle<()>>>,
    status: Arc<Mutex<PlaybackStatus>>,
    /// Monotonically increasing load-attempt id. Allocated synchronously in
    /// the command handler before any blocking/pipeline work starts.
    next_load_id: AtomicU64,
    /// Highest load id reserved so far. The actor refuses to start or publish
    /// an attempt that has already been superseded by a newer request.
    latest_load_id: Arc<AtomicU64>,
}

impl PlaybackService {
    pub fn spawn(factory: PipelineFactory, emit_status: StatusEmitter) -> Self {
        let status = Arc::new(Mutex::new(initial_status(DEFAULT_VOLUME)));
        let thread_status = Arc::clone(&status);
        let latest_load_id = Arc::new(AtomicU64::new(0));
        let actor_latest_load_id = Arc::clone(&latest_load_id);
        let (tx, rx) = mpsc::channel();
        let join = thread::Builder::new()
            .name("kay-playback-service".to_string())
            .spawn(move || {
                let mut actor = Actor {
                    pipeline: None,
                    active_load: None,
                    factory,
                    emit_status,
                    status: thread_status,
                    volume: DEFAULT_VOLUME,
                    last_status_emit: Instant::now(),
                    playback_sequence: 0,
                    latest_load_id: actor_latest_load_id,
                };
                actor.run(rx);
            })
            .expect("failed to spawn playback service thread");

        Self {
            tx,
            join: Mutex::new(Some(join)),
            status,
            next_load_id: AtomicU64::new(0),
            latest_load_id,
        }
    }

    /// Reserve the next monotonic load id. Call this synchronously when a load
    /// request arrives, before any async/blocking preparation, so events from
    /// a superseded load can be rejected by identity immediately.
    pub fn reserve_load_id(&self) -> u64 {
        let id = self.next_load_id.fetch_add(1, Ordering::SeqCst) + 1;
        self.latest_load_id.fetch_max(id, Ordering::SeqCst);
        id
    }

    /// Load with an already reserved id (used by the Tauri command so the id
    /// exists before the blocking task is dispatched).
    pub fn load_with_id(&self, load_id: u64, uri: &str) -> Result<PlaybackStatus, String> {
        self.request(|reply| Command::Load {
            load_id,
            uri: uri.to_string(),
            reply,
        })
    }

    /// Convenience wrapper for callers that do not pre-reserve an id.
    pub fn load(&self, uri: &str) -> Result<PlaybackStatus, String> {
        let load_id = self.reserve_load_id();
        self.load_with_id(load_id, uri)
    }

    pub fn pause(&self) -> Result<PlaybackStatus, String> {
        self.request(Command::Pause)
    }

    pub fn resume(&self) -> Result<PlaybackStatus, String> {
        self.request(Command::Resume)
    }

    pub fn seek(&self, position_ms: u64) -> Result<PlaybackStatus, String> {
        self.request(|reply| Command::Seek { position_ms, reply })
    }

    pub fn set_volume(&self, volume: f32) -> Result<PlaybackStatus, String> {
        self.request(|reply| Command::SetVolume { volume, reply })
    }

    pub fn stop(&self) -> Result<PlaybackStatus, String> {
        self.request(Command::Stop)
    }

    pub fn status(&self) -> PlaybackStatus {
        self.status
            .lock()
            .map(|guard| guard.clone())
            .unwrap_or_else(|_| initial_status(DEFAULT_VOLUME))
    }

    pub fn shutdown(&self) {
        let _ = self.tx.send(Command::Shutdown);
        let handle = self.join.lock().ok().and_then(|mut guard| guard.take());
        if let Some(handle) = handle {
            let _ = handle.join();
        }
    }

    fn request(&self, make: impl FnOnce(Reply) -> Command) -> Result<PlaybackStatus, String> {
        let (reply_tx, reply_rx) = mpsc::sync_channel(1);
        self.tx
            .send(make(reply_tx))
            .map_err(|_| "playback service is not running".to_string())?;
        reply_rx
            .recv()
            .map_err(|_| "playback service stopped before replying".to_string())?
    }
}

impl Drop for PlaybackService {
    fn drop(&mut self) {
        self.shutdown();
    }
}

#[derive(Debug, Clone)]
struct LoadIdentity {
    load_id: u64,
    track_path: String,
}

struct Actor {
    pipeline: Option<GstPipeline>,
    /// Identity of the pipeline currently installed (or the last failed
    /// attempt, whose error status must stay attributed to that attempt).
    active_load: Option<LoadIdentity>,
    factory: PipelineFactory,
    emit_status: StatusEmitter,
    status: Arc<Mutex<PlaybackStatus>>,
    volume: f32,
    last_status_emit: Instant,
    /// Monotonic per-successful-load counter published in every status so the
    /// frontend can tie an EOS to exactly one playback.
    playback_sequence: u64,
    latest_load_id: Arc<AtomicU64>,
}

impl Actor {
    fn run(&mut self, rx: Receiver<Command>) {
        loop {
            match rx.recv_timeout(CONTROL_TICK) {
                Ok(Command::Shutdown) => {
                    self.release_pipeline(true);
                    break;
                }
                Ok(command) => self.handle(command),
                Err(RecvTimeoutError::Timeout) => self.tick(),
                Err(RecvTimeoutError::Disconnected) => {
                    self.release_pipeline(true);
                    break;
                }
            }
        }
    }

    fn handle(&mut self, command: Command) {
        match command {
            Command::Load { load_id, uri, reply } => {
                let result = self.load(load_id, &uri);
                let _ = reply.send(result);
            }
            Command::Pause(reply) => {
                let result = self.pause();
                let _ = reply.send(result);
            }
            Command::Resume(reply) => {
                let result = self.resume();
                let _ = reply.send(result);
            }
            Command::Seek { position_ms, reply } => {
                let result = self.seek(position_ms);
                let _ = reply.send(result);
            }
            Command::SetVolume { volume, reply } => {
                let result = self.set_volume(volume);
                let _ = reply.send(result);
            }
            Command::Stop(reply) => {
                let result = self.stop();
                let _ = reply.send(result);
            }
            Command::Shutdown => unreachable!("shutdown handled by run loop"),
        }
    }

    fn load(&mut self, load_id: u64, uri: &str) -> Result<PlaybackStatus, String> {
        // A newer load was already requested before this command reached the
        // actor: it is superseded and must not disturb the active pipeline or
        // publish an error as if it were the current track.
        if load_id < self.latest_load_id.load(Ordering::SeqCst) {
            return Err(format!("load {load_id} superseded"));
        }

        self.release_pipeline(true);
        let identity = LoadIdentity {
            load_id,
            track_path: uri.to_string(),
        };
        self.active_load = Some(identity.clone());

        let path = PathBuf::from(uri);
        if !path.is_file() {
            let error = format!("file not found: {uri}");
            self.publish_error_for(&identity, error.clone());
            return Err(error);
        }

        let mut pipeline = match (self.factory)(&path, load_id, uri) {
            Ok(pipeline) => pipeline,
            Err(error) => {
                self.publish_error_for(&identity, error.clone());
                return Err(error);
            }
        };

        if let Err(error) = pipeline.set_volume(f64::from(self.volume)) {
            let _ = pipeline.shutdown(true);
            self.publish_error_for(&identity, error.clone());
            return Err(error);
        }

        if let Err(error) = pipeline.play() {
            let _ = pipeline.shutdown(true);
            self.publish_error_for(&identity, error.clone());
            return Err(error);
        }

        // Another load may have been reserved while the pipeline was being
        // built/started. Never publish this superseded attempt as active.
        if load_id < self.latest_load_id.load(Ordering::SeqCst) {
            let _ = pipeline.shutdown(true);
            return Err(format!("load {load_id} superseded"));
        }

        self.pipeline = Some(pipeline);
        self.playback_sequence = self.playback_sequence.saturating_add(1);
        let status = self.snapshot();
        self.publish(status.clone(), true);
        Ok(status)
    }

    fn pause(&mut self) -> Result<PlaybackStatus, String> {
        let Some(pipeline) = self.pipeline.as_ref() else {
            return Err("no active track".to_string());
        };
        pipeline.pause()?;
        let status = self.snapshot();
        self.publish(status.clone(), true);
        Ok(status)
    }

    fn resume(&mut self) -> Result<PlaybackStatus, String> {
        let Some(pipeline) = self.pipeline.as_mut() else {
            return Err("no active track".to_string());
        };
        pipeline.play()?;
        let status = self.snapshot();
        self.publish(status.clone(), true);
        Ok(status)
    }

    fn seek(&mut self, position_ms: u64) -> Result<PlaybackStatus, String> {
        let Some(pipeline) = self.pipeline.as_ref() else {
            return Err("no active track".to_string());
        };
        let was_playing = pipeline.is_playing();
        let position_ns = position_ms.saturating_mul(1_000_000);
        pipeline.seek(position_ns)?;
        let mut status = self.snapshot();
        if was_playing && status.error.is_none() {
            status.running = true;
        }
        if let Some(duration_ms) = status.duration_ms {
            status.position_ms = Some(position_ms.min(duration_ms));
        } else {
            status.position_ms = Some(position_ms);
        }
        self.publish(status.clone(), true);
        Ok(status)
    }

    fn set_volume(&mut self, volume: f32) -> Result<PlaybackStatus, String> {
        let volume = if volume.is_finite() {
            volume.clamp(0.0, 1.0)
        } else {
            return Err("volume must be finite".to_string());
        };
        self.volume = volume;

        if let Some(pipeline) = self.pipeline.as_ref()
            && let Err(error) = pipeline.set_volume(f64::from(volume))
        {
            return Err(error);
        }

        let status = self.snapshot();
        self.publish(status.clone(), true);
        Ok(status)
    }

    fn stop(&mut self) -> Result<PlaybackStatus, String> {
        let duration_ms = self
            .pipeline
            .as_ref()
            .and_then(|pipeline| pipeline.get_duration())
            .map(|ns| ns / 1_000_000);
        let emitted_frames = self
            .pipeline
            .as_ref()
            .map(|pipeline| pipeline.emitted_frames())
            .unwrap_or_else(|| self.snapshot().emitted_frames);
        let (load_id, track_path) = self.identity();

        self.release_pipeline(true);

        let status = PlaybackStatus {
            running: false,
            source: AudioFrameSource::Live,
            target_fps: 30,
            emitted_frames,
            error: None,
            position_ms: Some(0),
            duration_ms,
            volume: Some(self.volume),
            ended: false,
            playback_sequence: self.playback_sequence,
            load_id,
            track_path,
        };
        self.publish(status.clone(), true);
        Ok(status)
    }

    fn tick(&mut self) {
        let Some(pipeline) = self.pipeline.as_ref() else {
            return;
        };

        if let Some(error) = pipeline.fatal_error() {
            let error = format!("audio pipeline error: {error}");
            self.fail(error);
            return;
        }

        let mut eos = false;
        let mut bus_error = None;
        for event in pipeline.poll_bus_events() {
            match event {
                BusEvent::Eos => eos = true,
                BusEvent::Error(error) => bus_error = Some(error),
                BusEvent::Warning(warning) => log::warn!("{warning}"),
            }
        }

        if let Some(error) = bus_error {
            self.fail(error);
            return;
        }

        if eos {
            self.finish_eos();
            return;
        }

        let (load_id, track_path) = self.identity();
        let status = live_status(
            pipeline,
            self.volume,
            self.playback_sequence,
            load_id,
            track_path,
        );
        let heartbeat_due = self.last_status_emit.elapsed() >= STATUS_HEARTBEAT;
        self.publish(status, heartbeat_due);
    }

    fn finish_eos(&mut self) {
        let Some(pipeline) = self.pipeline.as_ref() else {
            return;
        };
        pipeline.finish_tap();
        let duration_ms = pipeline.get_duration().map(|ns| ns / 1_000_000);
        let position_ms = pipeline
            .get_position()
            .map(|ns| ns / 1_000_000)
            .or(duration_ms);
        let emitted_frames = pipeline.emitted_frames();
        let (load_id, track_path) = self.identity();

        self.release_pipeline(false);

        let status = PlaybackStatus {
            running: false,
            source: AudioFrameSource::Live,
            target_fps: 30,
            emitted_frames,
            error: None,
            ended: true,
            playback_sequence: self.playback_sequence,
            position_ms,
            duration_ms,
            volume: Some(self.volume),
            load_id,
            track_path,
        };
        self.publish(status, true);
    }

    fn fail(&mut self, error: String) {
        let (emitted_frames, duration_ms) = self
            .pipeline
            .as_ref()
            .map(|pipeline| (pipeline.emitted_frames(), pipeline.get_duration()))
            .unwrap_or((0, None));
        let (load_id, track_path) = self.identity();
        self.release_pipeline(true);

        let status = PlaybackStatus {
            running: false,
            source: AudioFrameSource::Live,
            target_fps: 30,
            emitted_frames,
            error: Some(error),
            position_ms: None,
            duration_ms: duration_ms.map(|ns| ns / 1_000_000),
            volume: Some(self.volume),
            ended: false,
            playback_sequence: self.playback_sequence,
            load_id,
            track_path,
        };
        self.publish(status, true);
    }

    fn identity(&self) -> (u64, Option<String>) {
        match self.active_load.as_ref() {
            Some(identity) => (identity.load_id, Some(identity.track_path.clone())),
            None => (0, None),
        }
    }

    /// Publish an error attributed to the *failed load attempt* that caused
    /// it, never to the previously running track's identity or duration.
    fn publish_error_for(&mut self, identity: &LoadIdentity, error: String) {
        let status = PlaybackStatus {
            running: false,
            source: AudioFrameSource::Live,
            target_fps: 30,
            emitted_frames: 0,
            error: Some(error),
            position_ms: None,
            duration_ms: None,
            volume: Some(self.volume),
            ended: false,
            playback_sequence: self.playback_sequence,
            load_id: identity.load_id,
            track_path: Some(identity.track_path.clone()),
        };
        self.publish(status, true);
    }

    fn release_pipeline(&mut self, discard_frames: bool) {
        if let Some(pipeline) = self.pipeline.take()
            && let Err(error) = pipeline.shutdown(discard_frames)
        {
            log::warn!("pipeline shutdown failed: {error}");
        }
    }

    fn snapshot(&self) -> PlaybackStatus {
        match (self.pipeline.as_ref(), self.active_load.as_ref()) {
            (Some(pipeline), Some(identity)) => live_status(
                pipeline,
                self.volume,
                self.playback_sequence,
                identity.load_id,
                Some(identity.track_path.clone()),
            ),
            _ => self
                .status
                .lock()
                .map(|status| status.clone())
                .unwrap_or_else(|_| initial_status(self.volume)),
        }
    }

    fn publish(&mut self, status: PlaybackStatus, force: bool) {
        if let Ok(mut guard) = self.status.lock() {
            *guard = status.clone();
        }
        if force || self.last_status_emit.elapsed() >= STATUS_HEARTBEAT {
            (self.emit_status)(&status);
            self.last_status_emit = Instant::now();
        }
    }
}

fn initial_status(volume: f32) -> PlaybackStatus {
    PlaybackStatus {
        running: false,
        source: AudioFrameSource::Live,
        target_fps: 30,
        emitted_frames: 0,
        error: None,
        position_ms: None,
        duration_ms: None,
        volume: Some(volume),
        ended: false,
        playback_sequence: 0,
        load_id: 0,
        track_path: None,
    }
}

fn live_status(
    pipeline: &GstPipeline,
    volume: f32,
    sequence: u64,
    load_id: u64,
    track_path: Option<String>,
) -> PlaybackStatus {
    PlaybackStatus {
        running: pipeline.is_playing(),
        source: AudioFrameSource::Live,
        target_fps: 30,
        emitted_frames: pipeline.emitted_frames(),
        error: pipeline.fatal_error(),
        position_ms: pipeline.get_position().map(|ns| ns / 1_000_000),
        duration_ms: pipeline.get_duration().map(|ns| ns / 1_000_000),
        volume: Some(pipeline.volume().unwrap_or(volume)),
        ended: false,
        playback_sequence: sequence,
        load_id,
        track_path,
    }
}
