export type AudioFrameSource = "DEMO";

export interface AudioFrame {
  sequence: number;
  timestampMs: number;
  rms: number;
  peak: number;
  low: number;
  mid: number;
  high: number;
  source: AudioFrameSource;
}

export interface DemoStatus {
  running: boolean;
  source: AudioFrameSource;
  targetFps: number;
  emittedFrames: number;
  error: string | null;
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

export function isAudioFrame(value: unknown): value is AudioFrame {
  if (value === null || typeof value !== "object") {
    return false;
  }

  const frame = value as Partial<AudioFrame>;
  return (
    Number.isSafeInteger(frame.sequence) &&
    (frame.sequence ?? -1) >= 0 &&
    Number.isSafeInteger(frame.timestampMs) &&
    (frame.timestampMs ?? -1) >= 0 &&
    frame.source === "DEMO" &&
    UNIT_FIELDS.every((field) => isFiniteUnit(frame[field]))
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
