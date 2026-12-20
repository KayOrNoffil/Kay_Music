export type AudioFrameSource = "DEMO" | "LIVE";

export type TrackIdentity = {
  trackName: string;
  artistName: string;
  albumName: string;
  durationSec: number;
};

export interface AudioFrame {
  sequence: number;
  timestampMs: number;
  rms: number;
  peak: number;
  low: number;
  mid: number;
  high: number;
  source: AudioFrameSource;
  /** Monotonic load-attempt id from Rust; 0 for DEMO (no LIVE load). */
  loadId: number;
  /** Track path/URI of the load, informational (correlation uses loadId). */
  trackPath?: string | null;
}

export interface DemoStatus {
  running: boolean;
  source: "DEMO";
  targetFps: number;
  emittedFrames: number;
  error: string | null;
}

export interface PlaybackStatus {
  running: boolean;
  source: AudioFrameSource;
  targetFps: number;
  emittedFrames: number;
  error: string | null;
  positionMs?: number | null;
  durationMs?: number | null;
  volume?: number | null;
  /** True only for the single status published by a natural EOS. */
  ended?: boolean | null;
  /** Monotonic per-load counter; ties an EOS to exactly one playback. */
  playbackSequence?: number | null;
  /** Monotonic load-attempt id; required (>0) for every LIVE status. */
  loadId?: number | null;
  /** Track path/URI of the load attempt, informational only. */
  trackPath?: string | null;
}

const UNIT_FIELDS = ["rms", "peak", "low", "mid", "high"] as const;

export function isFiniteUnit(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    value >= 0 &&
    value <= 1
  );
}

function isOptionalTimestamp(value: unknown): boolean {
  return (
    value === undefined ||
    value === null ||
    (Number.isSafeInteger(value) && (value as number) >= 0)
  );
}

export function isValidLoadId(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value > 0
  );
}

function isOptionalTrackPath(value: unknown): boolean {
  return value === undefined || value === null || typeof value === "string";
}

export function isAudioFrame(value: unknown): value is AudioFrame {
  if (value === null || typeof value !== "object") {
    return false;
  }

  const frame = value as Partial<AudioFrame>;
  const sourceValid = frame.source === "DEMO" || frame.source === "LIVE";
  const loadIdValid =
    typeof frame.loadId === "number" &&
    Number.isSafeInteger(frame.loadId) &&
    frame.loadId >= 0 &&
    (frame.source !== "LIVE" || frame.loadId > 0);
  return (
    Number.isSafeInteger(frame.sequence) &&
    (frame.sequence ?? -1) >= 0 &&
    Number.isSafeInteger(frame.timestampMs) &&
    (frame.timestampMs ?? -1) >= 0 &&
    sourceValid &&
    loadIdValid &&
    isOptionalTrackPath(frame.trackPath) &&
    UNIT_FIELDS.every((field) => isFiniteUnit(frame[field]))
  );
}

export function isAudioStatus(value: unknown): value is PlaybackStatus {
  if (value === null || typeof value !== "object") {
    return false;
  }

  const status = value as Partial<PlaybackStatus>;
  const sourceValid = status.source === "DEMO" || status.source === "LIVE";
  const loadIdValid =
    status.source === "LIVE"
      ? isValidLoadId(status.loadId)
      : status.loadId === undefined ||
        status.loadId === null ||
        (Number.isSafeInteger(status.loadId) && (status.loadId as number) >= 0);
  return (
    typeof status.running === "boolean" &&
    sourceValid &&
    loadIdValid &&
    isOptionalTrackPath(status.trackPath) &&
    Number.isSafeInteger(status.targetFps) &&
    (status.targetFps ?? 0) > 0 &&
    Number.isSafeInteger(status.emittedFrames) &&
    (status.emittedFrames ?? -1) >= 0 &&
    (status.error === null || typeof status.error === "string") &&
    (status.ended === undefined || status.ended === null || typeof status.ended === "boolean") &&
    (status.playbackSequence === undefined ||
      status.playbackSequence === null ||
      (Number.isSafeInteger(status.playbackSequence) && status.playbackSequence >= 0)) &&
    isOptionalTimestamp(status.positionMs) &&
    isOptionalTimestamp(status.durationMs) &&
    (status.volume === undefined ||
      status.volume === null ||
      isFiniteUnit(status.volume))
  );
}

export function isDemoStatus(value: unknown): value is DemoStatus {
  if (value === null || typeof value !== "object") {
    return false;
  }

  const status = value as Partial<DemoStatus>;
  return (
    typeof status.running === "boolean" &&
    status.source === "DEMO" &&
    Number.isSafeInteger(status.targetFps) &&
    (status.targetFps ?? 0) > 0 &&
    Number.isSafeInteger(status.emittedFrames) &&
    (status.emittedFrames ?? -1) >= 0 &&
    (status.error === null || typeof status.error === "string")
  );
}
