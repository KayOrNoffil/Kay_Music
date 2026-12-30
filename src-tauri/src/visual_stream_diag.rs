//! Bounded, read-only measurements for the GStreamer visual audio branch.
//!
//! This module is diagnostic only. It records arrival counts and intervals at
//! each stage after `tee`; it never changes queue/appsink properties, never
//! blocks the streaming thread, and keeps a fixed-size interval window.

use std::collections::VecDeque;
use std::sync::Mutex;
use std::time::Instant;

use serde::Serialize;

const SAMPLE_WINDOW: usize = 128;

#[derive(Debug, Default)]
struct StageRecorder {
    count: u64,
    bytes: u64,
    last_arrival: Option<Instant>,
    interval_sum_ms: f64,
    interval_count: u64,
    max_interval_ms: f64,
    recent_intervals_ms: VecDeque<f64>,
    first_pts_ns: Option<u64>,
    last_pts_ns: Option<u64>,
    pts_regressions: u64,
}

impl StageRecorder {
    fn observe(&mut self, now: Instant, pts_ns: Option<u64>, bytes: u64) {
        if let Some(previous) = self.last_arrival {
            let interval_ms = now.duration_since(previous).as_secs_f64() * 1000.0;
            self.interval_sum_ms += interval_ms;
            self.interval_count += 1;
            self.max_interval_ms = self.max_interval_ms.max(interval_ms);
            if self.recent_intervals_ms.len() == SAMPLE_WINDOW {
                self.recent_intervals_ms.pop_front();
            }
            self.recent_intervals_ms.push_back(interval_ms);
        }
        self.last_arrival = Some(now);
        self.count = self.count.saturating_add(1);
        self.bytes = self.bytes.saturating_add(bytes);
        if let Some(pts_ns) = pts_ns {
            if self.first_pts_ns.is_none() {
                self.first_pts_ns = Some(pts_ns);
            }
            if let Some(previous_pts) = self.last_pts_ns
                && pts_ns < previous_pts
            {
                self.pts_regressions = self.pts_regressions.saturating_add(1);
            }
            self.last_pts_ns = Some(pts_ns);
        }
    }

    fn snapshot(&self, stage: &'static str) -> StageSnapshot {
        let mut sorted: Vec<f64> = self.recent_intervals_ms.iter().copied().collect();
        sorted.sort_by(|a, b| a.total_cmp(b));
        let p95_interval_ms = if sorted.is_empty() {
            0.0
        } else {
            let index = ((sorted.len() - 1) as f64 * 0.95).round() as usize;
            sorted[index.min(sorted.len() - 1)]
        };
        let recent_mean = if self.recent_intervals_ms.is_empty() {
            0.0
        } else {
            self.recent_intervals_ms.iter().sum::<f64>() / self.recent_intervals_ms.len() as f64
        };
        StageSnapshot {
            stage,
            count: self.count,
            bytes: self.bytes,
            mean_interval_ms: if self.interval_count == 0 {
                0.0
            } else {
                self.interval_sum_ms / self.interval_count as f64
            },
            p95_interval_ms,
            max_interval_ms: self.max_interval_ms,
            current_rate_hz: if recent_mean > 0.0 {
                1000.0 / recent_mean
            } else {
                0.0
            },
            recent_intervals: self.recent_intervals_ms.len(),
            first_pts_ms: self.first_pts_ns.map(|ns| ns as f64 / 1_000_000.0),
            last_pts_ms: self.last_pts_ns.map(|ns| ns as f64 / 1_000_000.0),
            pts_regressions: self.pts_regressions,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StageSnapshot {
    pub stage: &'static str,
    pub count: u64,
    pub bytes: u64,
    pub mean_interval_ms: f64,
    pub p95_interval_ms: f64,
    pub max_interval_ms: f64,
    pub current_rate_hz: f64,
    pub recent_intervals: usize,
    pub first_pts_ms: Option<f64>,
    pub last_pts_ms: Option<f64>,
    pub pts_regressions: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VisualQueueConfig {
    pub max_size_buffers: u32,
    pub max_size_bytes: u32,
    pub max_size_time_ms: f64,
    pub leaky: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VisualQueueLevels {
    pub current_level_buffers: u32,
    pub current_level_bytes: u32,
    pub current_level_time_ms: f64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VisualAppSinkConfig {
    pub sync: bool,
    pub max_buffers: u32,
    pub leaky_type: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VisualStageSnapshot {
    pub queue_input: StageSnapshot,
    pub queue_output: StageSnapshot,
    pub appsink_sink: StageSnapshot,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VisualTapSnapshot {
    pub callbacks: u64,
    pub input_frames: u64,
    pub blocks: u64,
    pub full_blocks: u64,
    pub partial_blocks: u64,
    pub frames_in_blocks: u64,
    pub emitted_frames: u64,
    pub dropped_frames: u64,
    pub first_frame_sequence: Option<u64>,
    pub last_frame_sequence: Option<u64>,
    pub callback_count: u64,
    pub callback_mean_ms: f64,
    pub callback_max_ms: f64,
}

/// Telemetry shared by pad probes on the visual branch.
#[derive(Debug)]
pub struct VisualStreamTelemetry {
    queue_input: Mutex<StageRecorder>,
    queue_output: Mutex<StageRecorder>,
    appsink_sink: Mutex<StageRecorder>,
    queue_overrun_events: std::sync::atomic::AtomicU64,
}

impl Default for VisualStreamTelemetry {
    fn default() -> Self {
        Self {
            queue_input: Mutex::new(StageRecorder::default()),
            queue_output: Mutex::new(StageRecorder::default()),
            appsink_sink: Mutex::new(StageRecorder::default()),
            queue_overrun_events: std::sync::atomic::AtomicU64::new(0),
        }
    }
}

impl VisualStreamTelemetry {
    pub fn observe_queue_input(&self, now: Instant, pts_ns: Option<u64>, bytes: u64) {
        if let Ok(mut recorder) = self.queue_input.lock() {
            recorder.observe(now, pts_ns, bytes);
        }
    }

    pub fn observe_queue_output(&self, now: Instant, pts_ns: Option<u64>, bytes: u64) {
        if let Ok(mut recorder) = self.queue_output.lock() {
            recorder.observe(now, pts_ns, bytes);
        }
    }

    pub fn observe_appsink_sink(&self, now: Instant, pts_ns: Option<u64>, bytes: u64) {
        if let Ok(mut recorder) = self.appsink_sink.lock() {
            recorder.observe(now, pts_ns, bytes);
        }
    }

    pub fn observe_queue_overrun(&self) {
        self.queue_overrun_events
            .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    }

    pub fn queue_overrun_events(&self) -> u64 {
        self.queue_overrun_events
            .load(std::sync::atomic::Ordering::Relaxed)
    }

    pub fn stages(&self) -> VisualStageSnapshot {
        VisualStageSnapshot {
            queue_input: self
                .queue_input
                .lock()
                .map(|guard| guard.snapshot("queue_input"))
                .unwrap_or_else(|_| StageSnapshot::empty("queue_input")),
            queue_output: self
                .queue_output
                .lock()
                .map(|guard| guard.snapshot("queue_output"))
                .unwrap_or_else(|_| StageSnapshot::empty("queue_output")),
            appsink_sink: self
                .appsink_sink
                .lock()
                .map(|guard| guard.snapshot("appsink_sink"))
                .unwrap_or_else(|_| StageSnapshot::empty("appsink_sink")),
        }
    }
}

impl StageSnapshot {
    fn empty(stage: &'static str) -> Self {
        Self {
            stage,
            count: 0,
            bytes: 0,
            mean_interval_ms: 0.0,
            p95_interval_ms: 0.0,
            max_interval_ms: 0.0,
            current_rate_hz: 0.0,
            recent_intervals: 0,
            first_pts_ms: None,
            last_pts_ms: None,
            pts_regressions: 0,
        }
    }
}
