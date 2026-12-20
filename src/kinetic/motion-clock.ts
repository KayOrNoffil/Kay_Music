// Deterministic motion clock for KINETIC K2.3.1.
// Keeps animation time separate from audio playback position.
// Playback position is supplied by the existing playback/timeline data
// (AudioFrame.timestampMs / PlaybackStatus.positionMs); this clock only
// advances animation time while playing.
// No Math.random(), no dependency on AudioFrame.sequence.

export interface MotionClockState {
  nowMs: number;
  deltaSec: number;
  playing: boolean;
  animationMs: number;
  reducedMotion: boolean;
}

// Clamp unusually large frame deltas (e.g. after tab suspension) to ~100 ms.
const MAX_DELTA_SEC = 0.1;

function isValidTime(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

export class MotionClock {
  private nowMs: number;
  private lastMs: number;
  private deltaSec: number;
  private playing: boolean;
  private animationMs: number;
  private reducedMotion: boolean;

  constructor() {
    const now = performance.now();
    this.nowMs = now;
    this.lastMs = now;
    this.deltaSec = 0;
    this.playing = false;
    this.animationMs = 0;
    this.reducedMotion = false;
  }

  tick(nowMs: number): MotionClockState {
    const current = isValidTime(nowMs) ? nowMs : this.lastMs;
    let delta = current - this.lastMs;
    if (!Number.isFinite(delta) || delta < 0) {
      delta = 0;
    }
    const deltaSec = Math.min(delta / 1000, MAX_DELTA_SEC);

    this.nowMs = current;
    this.lastMs = current;
    this.deltaSec = deltaSec;

    if (this.playing && !this.reducedMotion) {
      this.animationMs += deltaSec * 1000;
    }
    // Reduced motion: animationMs stays frozen -> stable, predictable state.

    return this.getState();
  }

  setPlaying(playing: boolean): void {
    this.playing = playing;
  }

  setReducedMotion(reducedMotion: boolean): void {
    this.reducedMotion = reducedMotion;
  }

  reanchor(nowMs?: number): void {
    // Keep animationMs so camera/reveal phases do not jump after a seek or a
    // pause/resume edge. Only the frame-time anchor is moved.
    const now = isValidTime(nowMs) ? nowMs : performance.now();
    this.nowMs = now;
    this.lastMs = now;
    this.deltaSec = 0;
  }

  reset(nowMs?: number): void {
    const now = isValidTime(nowMs) ? nowMs : performance.now();
    this.nowMs = now;
    this.lastMs = now;
    this.deltaSec = 0;
    this.animationMs = 0;
  }

  getState(): MotionClockState {
    return {
      nowMs: this.nowMs,
      deltaSec: this.deltaSec,
      playing: this.playing,
      animationMs: this.animationMs,
      reducedMotion: this.reducedMotion,
    };
  }
}
