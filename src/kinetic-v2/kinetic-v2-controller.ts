// KINETIC V2.0 — host-side controller for the vendored reference engine.
//
// One controller owns one iframe. The reference engine owns exactly one rAF
// loop inside that iframe. KAY never starts a second loop here and never
// touches the V1 KineticController. Removing the iframe releases every DOM,
// CSS animation and rAF loop of this engine.

import type { KineticTrack } from "../kinetic/kinetic-types.ts";
import {
  buildReferenceTrackPayload,
  referenceTrackSignature,
  type ReferenceTrackPayload,
} from "./kinetic-v2-track.ts";

export interface KineticV2Options {
  transition?: string;
  layout?: string;
  camera?: string;
  chaos?: number;
  react?: number;
  carry?: boolean;
  reduceMotion?: boolean;
  accent?: string;
  winterEnabled?: boolean;
  winterSnowfall?: number;
  winterAccumulation?: number;
  winterCameraSensitivity?: number;
  winterTreeVisible?: boolean;
  winterLighting?: number;
}

export interface KineticV2AudioInput {
  low: number;
  mid: number;
  high: number;
  rms: number;
}

interface KineticV2Handle {
  configure(options: KineticV2Options): boolean;
  setTrack(payload: ReferenceTrackPayload): number;
  setPlayback(payload: { playing: boolean; positionSec: number }): boolean;
  seek(positionSec: number): boolean;
  setAudio(input: KineticV2AudioInput): boolean;
  getDiagnostics(): Record<string, unknown>;
}

interface KineticV2FrameWindow extends Window {
  KAY_KINETIC_V2?: KineticV2Handle;
}

export class KineticV2Controller {
  private frame: HTMLIFrameElement | null = null;
  private handle: KineticV2Handle | null = null;
  private pendingTrack: ReferenceTrackPayload | null = null;
  private pendingOptions: KineticV2Options = {};
  private pendingPlayback: { playing: boolean; positionSec: number } | null = null;
  private lastTrackSignature = "";
  private trackDelivered = false;
  private lastPlaybackPlaying: boolean | null = null;
  private lastPlaybackPositionSec = 0;
  private lastPlaybackAt = 0;
  private lastOptionsSignature = "";
  private lastSeekAt = 0;
  private lastSyncResult: unknown = null;
  private lastSyncError: string | null = null;

  readonly onLoad = (): void => {
    this.bindHandle();
  };

  attach(frame: HTMLIFrameElement): void {
    if (this.frame === frame) return;
    this.detach(false);
    this.frame = frame;
    frame.addEventListener("load", this.onLoad);
    // A cached srcdoc may already be complete by the time the effect runs.
    if (frame.contentWindow) {
      this.bindHandle();
    }
  }

  detach(resetLoadSignature = true): void {
    if (this.frame) {
      this.frame.removeEventListener("load", this.onLoad);
    }
    this.frame = null;
    this.handle = null;
    this.pendingTrack = null;
    this.pendingPlayback = null;
    this.trackDelivered = false;
    this.lastPlaybackPlaying = null;
    this.lastPlaybackAt = 0;
    if (resetLoadSignature) {
      this.lastTrackSignature = "";
      this.lastOptionsSignature = "";
    }
  }

  get isReady(): boolean {
    return this.handle !== null;
  }

  /** Called from the iframe load event and once when it is already ready. */
  private bindHandle(): void {
    const frame = this.frame;
    if (!frame) return;
    try {
      const win = frame.contentWindow as KineticV2FrameWindow | null;
      const handle = win?.KAY_KINETIC_V2;
      if (!handle || typeof handle.setTrack !== "function") {
        return;
      }
      this.handle = handle;
      // Apply the latest known state. If a track was queued before load, the
      // engine receives it now; no separate player is started.
      if (this.lastOptionsSignature) {
        try {
          handle.configure(this.pendingOptions);
        } catch {
          // The host keeps working even if a visual option is unsupported.
        }
      }
      if (this.pendingTrack) {
        try {
          this.lastSyncResult = handle.setTrack(this.pendingTrack);
          this.lastSyncError = null;
          this.lastTrackSignature = referenceTrackSignature(this.pendingTrack);
          this.trackDelivered = true;
          this.pendingTrack = null;
        } catch (error) {
          // A failed track send must not crash playback; a later sync retries.
          this.lastSyncError =
            error instanceof Error ? error.message : String(error);
          this.trackDelivered = false;
        }
      }
      if (this.pendingPlayback) {
        try {
          handle.setPlayback(this.pendingPlayback);
          this.lastPlaybackPlaying = this.pendingPlayback.playing;
          this.lastPlaybackPositionSec = this.pendingPlayback.positionSec;
          this.lastPlaybackAt = performance.now();
        } catch {
          // ignore and retry on the next status event
        }
        this.pendingPlayback = null;
      }
    } catch {
      // A browser without same-origin srcdoc access simply leaves V2 unbound.
      this.handle = null;
    }
  }

  configure(options: KineticV2Options): void {
    this.pendingOptions = { ...this.pendingOptions, ...options };
    const signature = JSON.stringify(this.pendingOptions);
    if (signature === this.lastOptionsSignature) return;
    this.lastOptionsSignature = signature;
    try {
      this.handle?.configure(this.pendingOptions);
    } catch {
      // keep the last known valid configuration
    }
  }

  syncTrack(
    track: KineticTrack,
    playing: boolean,
    positionMs: number,
    durationMs?: number | null,
  ): void {
    const payload = buildReferenceTrackPayload(track, playing, positionMs, durationMs);
    const signature = referenceTrackSignature(payload);
    if (signature === this.lastTrackSignature && this.trackDelivered) return;
    this.lastTrackSignature = signature;
    // Playing/position are intentionally excluded from the signature so a
    // purely temporal status update never rebuilds a displayed line.
    this.pendingTrack = payload;
    this.pendingPlayback = {
      playing,
      positionSec: Math.max(0, positionMs / 1000),
    };
    try {
      if (!this.handle) {
        this.lastSyncResult = "not-bound";
        this.trackDelivered = false;
        return;
      }
      this.lastSyncResult = this.handle.setTrack(payload);
      this.lastSyncError = null;
      this.trackDelivered = true;
      this.lastPlaybackPlaying = playing;
      this.lastPlaybackPositionSec = payload.positionSec;
      this.lastPlaybackAt = performance.now();
      this.pendingTrack = null;
      this.pendingPlayback = null;
    } catch (error) {
      this.lastSyncError = error instanceof Error ? error.message : String(error);
      this.trackDelivered = false;
      // retried on the next sync (for example when the iframe finishes loading)
    }
  }

  setPlayback(playing: boolean, positionMs: number): void {
    if (!Number.isFinite(positionMs)) return;
    const positionSec = Math.max(0, positionMs / 1000);
    const now = performance.now();
    if (this.lastPlaybackPlaying !== null) {
      const elapsed = this.lastPlaybackPlaying
        ? Math.max(0, (now - this.lastPlaybackAt) / 1000)
        : 0;
      const predicted = this.lastPlaybackPositionSec + elapsed;
      // The engine runs its own clock between syncs. Only correct real drift
      // or an explicit transport change, so status polls do not make lyric
      // lines jitter at boundaries.
      if (
        playing === this.lastPlaybackPlaying &&
        Math.abs(positionSec - predicted) <= 0.25
      ) {
        return;
      }
    }
    this.pendingPlayback = { playing, positionSec };
    if (!this.handle) return;
    try {
      this.handle.setPlayback(this.pendingPlayback);
      this.lastPlaybackPlaying = playing;
      this.lastPlaybackPositionSec = positionSec;
      this.lastPlaybackAt = now;
      this.pendingPlayback = null;
    } catch {
      // queued until the iframe is ready
    }
  }

  seek(positionMs: number): void {
    if (!Number.isFinite(positionMs)) return;
    const now = performance.now();
    if (now - this.lastSeekAt < 40) return;
    this.lastSeekAt = now;
    const positionSec = Math.max(0, positionMs / 1000);
    this.lastPlaybackPositionSec = positionSec;
    this.lastPlaybackAt = now;
    this.pendingPlayback = null;
    try {
      this.handle?.seek(positionSec);
    } catch {
      // normal playback sync will recover the position
    }
  }

  setAudio(audio: KineticV2AudioInput): void {
    if (!this.handle) return;
    try {
      this.handle.setAudio(audio);
    } catch {
      // one malformed frame must not interrupt the host player
    }
  }

  getDiagnostics(): Record<string, unknown> | null {
    try {
      return this.handle?.getDiagnostics() ?? null;
    } catch {
      return null;
    }
  }

  getHostDiagnostics(): Record<string, unknown> {
    return {
      bound: this.handle !== null,
      lastSyncResult: this.lastSyncResult,
      lastSyncError: this.lastSyncError,
      pendingTrackLines: this.pendingTrack?.lines.length ?? null,
      lastTrackSignatureLength: this.lastTrackSignature.length,
    };
  }
}
