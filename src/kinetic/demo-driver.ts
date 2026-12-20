// Browser-only DEMO audio source for KINETIC (K2.8 verification aid).
//
// In the Tauri runtime the Rust side emits AudioFrame events at 30 Hz. In a
// plain browser there is no IPC, so the KINETIC pipeline would never advance.
// This driver mirrors the Rust demo generator (src-tauri/src/demo_audio.rs,
// demo_frame) closely enough to exercise the real pipeline: same 30 Hz cadence,
// same normalized bands, same sequence/timestamp semantics, and a line index
// derived from the elapsed demo time.
//
// It is enabled only when the app runs outside Tauri (or when ?demo=1 is given),
// never in production Tauri playback.

import type { AudioFrame } from "../audio-contract.ts";

export interface DemoDriverOptions {
  lineCount: number;
  /** How long each demo line stays on screen (ms). */
  lineMs?: number;
  /** Emission rate; matches the Rust DEMO_TARGET_FPS. */
  fps?: number;
  onFrame: (frame: AudioFrame) => void;
  onLine: (index: number) => void;
}

export interface DemoDriverHandle {
  stop: () => void;
}

const DEFAULT_LINE_MS = 3000;
const DEFAULT_FPS = 30;

// Same shape as the Rust generator: a 1.8 Hz beat envelope, a slow swell and a
// shimmer, mapped to normalized bands.
export function demoAudioFrame(sequence: number, elapsedSeconds: number): AudioFrame {
  const elapsed = Number.isFinite(elapsedSeconds) && elapsedSeconds >= 0 ? elapsedSeconds : 0;
  const beatPhase = (elapsed * 1.8) % 1;
  const beat = Math.exp(-beatPhase * 6);
  const swell = 0.5 + 0.5 * Math.sin(elapsed * 0.65);
  const shimmer = 0.5 + 0.5 * Math.sin(elapsed * 3.4 + 1.7);
  const rms = Math.min(1, Math.max(0, 0.16 + 0.14 * swell + 0.18 * beat + 0.03 * shimmer));
  const peak = Math.min(
    1,
    Math.max(0, rms + 0.12 + 0.09 * Math.abs(Math.sin(elapsed * 1.27)) + 0.05 * beat),
  );
  const low = Math.min(1, Math.max(0, 0.2 + 0.42 * beat + 0.1 * swell));
  const mid = Math.min(
    1,
    Math.max(0, 0.18 + 0.2 * Math.abs(Math.sin(elapsed * 0.9 + 1.1)) + 0.12 * beat),
  );
  const high = Math.min(
    1,
    Math.max(0, 0.1 + 0.12 * shimmer + 0.06 * Math.abs(Math.sin(elapsed * 5.3))),
  );
  return {
    sequence,
    timestampMs: Math.round(elapsed * 1000),
    rms,
    peak,
    low,
    mid,
    high,
    source: "DEMO",
    loadId: 0,
    trackPath: null,
  };
}

export function startDemoDriver(options: DemoDriverOptions): DemoDriverHandle {
  const lineMs = options.lineMs ?? DEFAULT_LINE_MS;
  const fps = options.fps ?? DEFAULT_FPS;
  const intervalMs = 1000 / Math.max(1, fps);
  let sequence = 0;
  let lastLine = -1;
  let stopped = false;
  const startedAt = performance.now();
  let timer: ReturnType<typeof setInterval> | null = null;

  const emit = (): void => {
    if (stopped) return;
    const elapsedMs = performance.now() - startedAt;
    const frame = demoAudioFrame(sequence, elapsedMs / 1000);
    sequence += 1;
    options.onFrame(frame);
    const index =
      options.lineCount > 0 ? Math.floor(elapsedMs / lineMs) % options.lineCount : -1;
    if (index !== lastLine) {
      lastLine = index;
      options.onLine(index);
    }
  };

  timer = setInterval(emit, intervalMs);
  emit();

  return {
    stop: () => {
      stopped = true;
      if (timer !== null) clearInterval(timer);
      timer = null;
    },
  };
}

// Diagnostics switch: ?demo=1 forces the browser demo, ?lineMs=1200 changes the
// demo line pacing (used by the visual verification harness).
export function readDemoOptions(
  search: string = typeof window === "undefined" ? "" : window.location.search,
): { forceDemo: boolean; lineMs: number; wordTimings: boolean } {
  let forceDemo = false;
  let lineMs = DEFAULT_LINE_MS;
  let wordTimings = false;
  try {
    const params = new URLSearchParams(search);
    forceDemo = params.get("demo") === "1";
    // Diagnostics: run the demo with real word timings instead of derived ones.
    wordTimings = params.get("words") === "1";
    const raw = Number(params.get("lineMs"));
    if (Number.isFinite(raw) && raw >= 300 && raw <= 15000) {
      lineMs = raw;
    }
  } catch {
    // Ignore malformed query strings.
  }
  return { forceDemo, lineMs, wordTimings };
}
