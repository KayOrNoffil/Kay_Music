// Conservative audio-reactive state for KINETIC K2.2.
// Uses only the existing normalized AudioFrame values; no new DSP, no raw PCM.
//
// K2.6b: owns the bounded, smoothed musical response only. It never modifies
// camera or word transforms directly. The response has two layers:
//   1. A slow energy envelope (long time constant) for atmospheric intensity.
//   2. A bounded amplitude-onset impulse ("transient") with decay. This is NOT
//      beat/onset detection: it only reacts to a significant frame-to-frame
//      rise in the existing peak value, with a refractory interval, so
//      sustained loud audio cannot retrigger it continuously.

import type { AudioFrame } from "../audio-contract.ts";
import type { KineticAudioState } from "./kinetic-types.ts";
import { clampUnit, smoothValue } from "../visual-engine-core.ts";

// Audio is considered stale when no frame arrived for this long. Stale audio
// must not keep generating motion.
export const STALE_AUDIO_MS = 1000;

// Slow envelope time constant. Chosen inside the 0.5-1.0 s range so 30-60 Hz
// frame-to-frame fluctuations average out while musical sections still read.
export const ENERGY_TAU_SEC = 0.65;

// A transient needs a peak rise of at least 0.14 of the normalized range on a
// new frame, from a peak of at least 0.30. Below that the change is not a
// meaningful accent and must not move anything.
export const TRANSIENT_RISE_THRESHOLD = 0.14;
export const TRANSIENT_MIN_PEAK = 0.3;

// Refractory interval: sustained loud audio cannot retrigger an impulse sooner
// than ~3 frames at 60 fps; the decay keeps the tail smooth.
export const TRANSIENT_REFRACTORY_MS = 320;
export const TRANSIENT_DECAY_TAU_SEC = 0.3;
export const TRANSIENT_GAIN = 2.2;

export class AudioReactiveState {
  private low = 0;
  private mid = 0;
  private high = 0;
  private rms = 0;
  private peak = 0;
  private energy = 0;
  private transient = 0;
  private updatedAt = 0;
  private lastMs = 0;
  private lastRawPeak = 0;
  private lastSequence: number | null = null;
  private lastImpulseAtMs = -Infinity;
  private impulseCount = 0;

  update(frame: AudioFrame, nowMs: number = performance.now()): void {
    const now = Number.isFinite(nowMs) ? nowMs : performance.now();
    const dt =
      this.lastMs === 0 ? 0.033 : Math.min(0.05, Math.max(0, (now - this.lastMs) / 1000));
    this.lastMs = now;

    const rawLow = clampUnit(frame.low);
    const rawMid = clampUnit(frame.mid);
    const rawHigh = clampUnit(frame.high);
    const rawRms = clampUnit(frame.rms);
    const rawPeak = clampUnit(frame.peak);

    this.low = smoothValue(this.low, rawLow, dt, 0.14);
    this.mid = smoothValue(this.mid, rawMid, dt, 0.14);
    this.high = smoothValue(this.high, rawHigh, dt, 0.16);
    this.rms = smoothValue(this.rms, rawRms, dt, 0.10);
    this.peak = smoothValue(this.peak, rawPeak, dt, 0.12);

    // Slow envelope: broad full-band intensity, deliberately slower than the
    // per-band values above.
    const envelopeTarget = clampUnit(
      Math.max(rawRms, (rawLow + rawMid + rawHigh) / 3),
    );
    this.energy = smoothValue(this.energy, envelopeTarget, dt, ENERGY_TAU_SEC);

    // Transients decay on every update, including quiet frames.
    this.transient = smoothValue(this.transient, 0, dt, TRANSIENT_DECAY_TAU_SEC);

    // Sequence guard: duplicate frames never retrigger. A decrease means a new
    // source/track (e.g. LIVE -> DEMO); re-arm without emitting an impulse.
    const newFrame =
      this.lastSequence === null || frame.sequence > this.lastSequence;
    const sourceReset =
      this.lastSequence !== null && frame.sequence < this.lastSequence;
    if (sourceReset) {
      this.lastRawPeak = rawPeak;
    }

    const rise = rawPeak - this.lastRawPeak;
    if (
      newFrame &&
      rise >= TRANSIENT_RISE_THRESHOLD &&
      rawPeak >= TRANSIENT_MIN_PEAK &&
      now - this.lastImpulseAtMs >= TRANSIENT_REFRACTORY_MS
    ) {
      this.transient = clampUnit(
        Math.max(this.transient, rise * TRANSIENT_GAIN),
      );
      this.lastImpulseAtMs = now;
      this.impulseCount += 1;
    }

    this.lastRawPeak = rawPeak;
    this.lastSequence = frame.sequence;
    this.updatedAt = now;
  }

  getState(nowMs: number = performance.now()): KineticAudioState {
    const now = Number.isFinite(nowMs) ? nowMs : performance.now();
    const stale = this.updatedAt === 0 || now - this.updatedAt > STALE_AUDIO_MS;
    return {
      low: this.low,
      mid: this.mid,
      high: this.high,
      rms: this.rms,
      peak: this.peak,
      // Stale audio contributes no musical response.
      energy: stale ? 0 : this.energy,
      transient: stale ? 0 : this.transient,
      updatedAt: this.updatedAt,
      stale,
    };
  }

  isStale(nowMs: number = performance.now()): boolean {
    const now = Number.isFinite(nowMs) ? nowMs : performance.now();
    return this.updatedAt === 0 || now - this.updatedAt > STALE_AUDIO_MS;
  }

  // Debug/testing accessor for the bounded impulse count.
  getImpulseCount(): number {
    return this.impulseCount;
  }

  reset(): void {
    this.low = 0;
    this.mid = 0;
    this.high = 0;
    this.rms = 0;
    this.peak = 0;
    this.energy = 0;
    this.transient = 0;
    this.updatedAt = 0;
    this.lastMs = 0;
    this.lastRawPeak = 0;
    this.lastSequence = null;
    this.lastImpulseAtMs = -Infinity;
    this.impulseCount = 0;
  }
}
