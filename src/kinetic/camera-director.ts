// Continuous cinematic camera for KINETIC K2.8.
//
// Camera state persists across lyric lines. Two independent motion sources are
// combined here and nowhere else:
//
//   1. Base motion — a deliberate, one-shot travel from the pose that is
//      currently on screen to the pose the new shot asks for, eased with a
//      smoothstep over a shot-specific duration. It is a function of elapsed
//      time, not a spring chasing a moving target, so it can never micro-jitter
//      and it always comes to an exact rest.
//
//   2. Music response — a bounded, deadbanded zoom bias from the slow energy
//      envelope plus a tiny transient breath. Capped at +2% / +0.4% and never
//      applied to position or rotation, so loudness cannot move the frame.
//
// Safe-area handling: a composition keeps every essential word inside its safe
// rect, which reserves roughly 6.5% of the viewport as camera headroom. The
// clamp therefore validates against the viewport (with a 0.8 headroom pan
// limit) instead of demanding the focal stay inside the safe rect. That is what
// turns the authored ±0.022–0.06 viewport camera plans into visible motion
// instead of collapsing them to identity.

import type { CameraState } from "./camera.ts";
import { clampCameraState, defaultCameraState } from "./camera.ts";
import type { DisplayPolicy } from "./display-policy.ts";
import { FOCAL_BLEED_MIN_VISIBLE, FOCAL_CONTAIN_MIN_VISIBLE } from "./display-policy.ts";
import type { KineticAudioState } from "./kinetic-types.ts";
import type { CameraMove, CameraPlan } from "./shot-types.ts";
import {
  clampCameraForComposition,
  type Obb,
  type Rect,
} from "./geometry.ts";

// Frame deltas are clamped so tab suspension cannot teleport the camera.
const MAX_DELTA_SEC = 0.1;

// Hard bounds. The base path is far inside these; they exist as a safety net
// for the frame where a clamp discontinuity or a viewport change lands.
const POSITION_MAX_SPEED = 180; // px/s
const POSITION_MAX_ACCEL = 900; // px/s^2
const ZOOM_MAX_SPEED = 0.45; // zoom units/s
const ZOOM_MAX_ACCEL = 1.8; // zoom units/s^2
const ROTATE_MAX_SPEED = 8; // deg/s
const ROTATE_MAX_ACCEL = 30; // deg/s^2

// Audio response: only the slow envelope may bias zoom, capped at 2% total.
const AUDIO_ENERGY_DEADBAND = 0.04; // normalized energy units
const AUDIO_ZOOM_GAIN = 0.02; // <= 1.02x zoom
const AUDIO_TRANSIENT_ZOOM = 0.004; // <= 0.4% accent breath

// Retarget threshold: the destination must move this much before the base path
// is restarted, so per-frame plan noise cannot freeze or stutter the travel.
const RETARGET_POS = 0.75; // px
const RETARGET_ZOOM = 0.002;
const RETARGET_ROTATE = 0.05; // deg

// Base-motion duration per shot behaviour (ms).
const TRAVEL_MS: Record<CameraMove, number> = {
  settle: 1200,
  hold: 1200,
  push: 1700,
  drift: 2200,
  dolly: 1900,
  pan: 1600,
  crane: 1700,
  stream: 1800,
  follow: 1800,
  open: 1700,
};

interface CameraVelocity {
  x: number;
  y: number;
  zoom: number;
  rotate: number;
}

interface CameraPath {
  from: CameraState;
  to: CameraState;
  durationSec: number;
  elapsedSec: number;
  behavior: CameraMove;
}

function zeroVelocity(): CameraVelocity {
  return { x: 0, y: 0, zoom: 0, rotate: 0 };
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function finiteOr(value: number | undefined, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function smoothstep(value: number): number {
  const t = clamp(value, 0, 1);
  return t * t * (3 - 2 * t);
}

function lerp(from: number, to: number, amount: number): number {
  return from + (to - from) * amount;
}

// Settle thresholds: snap to the destination and stop, avoiding endless
// micro-motion. Kept small enough that the velocity change at settle stays far
// inside the acceleration bound.
const SETTLE_POS = 0.05; // px
const SETTLE_ZOOM = 0.0002; // zoom units
const SETTLE_ROTATE = 0.01; // deg
const SETTLE_SPEED_POS = 4; // px/s
const SETTLE_SPEED_ZOOM = 0.01; // zoom units/s
const SETTLE_SPEED_ROTATE = 0.2; // deg/s
const RESPONSE = 3.6; // 1/s, natural settling rate

function approachAxis(
  current: number,
  target: number,
  velocity: number,
  deltaSec: number,
  maxSpeed: number,
  maxAccel: number,
  settleDelta: number,
  settleSpeed: number,
): { value: number; velocity: number } {
  const delta = target - current;
  const implicitSpeed = Math.abs(delta) / Math.max(deltaSec, 1e-6);
  if (
    Math.abs(delta) <= settleDelta &&
    Math.abs(velocity) <= settleSpeed &&
    implicitSpeed <= settleSpeed
  ) {
    return { value: target, velocity: 0 };
  }

  const desiredVelocity = clamp(delta * RESPONSE, -maxSpeed, maxSpeed);
  const velocityStep = clamp(
    desiredVelocity - velocity,
    -maxAccel * deltaSec,
    maxAccel * deltaSec,
  );
  let nextVelocity = clamp(velocity + velocityStep, -maxSpeed, maxSpeed);
  let nextValue = current + nextVelocity * deltaSec;

  if ((target - current) * (target - nextValue) <= 0) {
    nextValue = target;
    nextVelocity = 0;
  }

  return { value: nextValue, velocity: nextVelocity };
}

// Bound one frame's motion to the documented speed/acceleration envelope.
function boundStep(
  current: CameraState,
  desired: CameraState,
  velocity: CameraVelocity,
  deltaSec: number,
): { state: CameraState; velocity: CameraVelocity } {
  const dt = Math.max(1e-4, deltaSec);
  const x = approachAxis(
    current.x, desired.x, velocity.x, dt,
    POSITION_MAX_SPEED, POSITION_MAX_ACCEL, SETTLE_POS, SETTLE_SPEED_POS,
  );
  const y = approachAxis(
    current.y, desired.y, velocity.y, dt,
    POSITION_MAX_SPEED, POSITION_MAX_ACCEL, SETTLE_POS, SETTLE_SPEED_POS,
  );
  const zoom = approachAxis(
    current.zoom, desired.zoom, velocity.zoom, dt,
    ZOOM_MAX_SPEED, ZOOM_MAX_ACCEL, SETTLE_ZOOM, SETTLE_SPEED_ZOOM,
  );
  const rotate = approachAxis(
    current.rotate, desired.rotate, velocity.rotate, dt,
    ROTATE_MAX_SPEED, ROTATE_MAX_ACCEL, SETTLE_ROTATE, SETTLE_SPEED_ROTATE,
  );

  return {
    state: clampCameraState({
      x: x.value,
      y: y.value,
      zoom: zoom.value,
      rotate: rotate.value,
    }),
    velocity: { x: x.velocity, y: y.velocity, zoom: zoom.velocity, rotate: rotate.velocity },
  };
}

export class CameraDirector {
  private current: CameraState = defaultCameraState();
  private target: CameraState = defaultCameraState();
  private velocity: CameraVelocity = zeroVelocity();
  private path: CameraPath | null = null;
  private appliedEnergy = 0;
  private appliedTransient = 0;
  private reducedMotion = false;
  private viewport = { width: 1, height: 1 };
  private lastPolicy: DisplayPolicy = "CONTAIN";

  setViewport(width: number, height: number): void {
    const changed =
      Math.round(width) !== Math.round(this.viewport.width) ||
      Math.round(height) !== Math.round(this.viewport.height);
    this.viewport.width = Math.max(1, width);
    this.viewport.height = Math.max(1, height);
    this.current = clampCameraState(this.current);
    this.target = clampCameraState(this.target);
    if (changed && this.path) {
      // A resized viewport invalidates the authored target; restart the travel
      // from where the camera is so nothing jumps.
      this.path = { ...this.path, from: this.current, elapsedSec: 0 };
    }
  }

  reset(): void {
    this.current = defaultCameraState();
    this.target = defaultCameraState();
    this.velocity = zeroVelocity();
    this.path = null;
    this.appliedEnergy = 0;
    this.appliedTransient = 0;
  }

  reanchor(): void {
    // Preserve the pose; drop accumulated velocity and restart the remaining
    // travel from the current pose so a seek or resume cannot jump.
    this.velocity = zeroVelocity();
    this.target = clampCameraState(this.target);
    if (this.path) {
      this.path = { ...this.path, from: { ...this.current }, elapsedSec: 0 };
    }
  }

  setReducedMotion(reducedMotion: boolean): void {
    this.reducedMotion = reducedMotion;
    if (reducedMotion) {
      this.current = defaultCameraState();
      this.target = defaultCameraState();
      this.velocity = zeroVelocity();
      this.path = null;
      this.appliedEnergy = 0;
      this.appliedTransient = 0;
    }
  }

  getState(): CameraState {
    if (this.reducedMotion) {
      return defaultCameraState();
    }
    return clampCameraState(this.current);
  }

  private audioEnergy(audio: KineticAudioState): number {
    if (audio.stale === true) {
      this.appliedEnergy = 0;
      this.appliedTransient = 0;
      return 0;
    }
    const raw = clamp(finiteOr(audio.energy, 0), 0, 1);
    if (Math.abs(raw - this.appliedEnergy) >= AUDIO_ENERGY_DEADBAND) {
      this.appliedEnergy = raw;
    }
    const transient = clamp(finiteOr(audio.transient, 0), 0, 1);
    // Accents are quantised as well; the deadband keeps them from re-targeting
    // the zoom on every frame.
    if (Math.abs(transient - this.appliedTransient) >= 0.15) {
      this.appliedTransient = transient;
    }
    return this.appliedEnergy;
  }

  // Camera headroom: the safe rect reserves ~6.5% of the smaller axis. Keep the
  // pan inside 80% of that so no essential word can ever reach the edge.
  private headroom(): { x: number; y: number } {
    const pad = Math.max(14, Math.min(this.viewport.width, this.viewport.height) * 0.065);
    return { x: pad * 0.8, y: pad * 0.7 };
  }

  private clampTarget(
    camera: CameraState,
    focal: Obb,
    supportBounds: Obb[],
    policy: DisplayPolicy,
  ): CameraState {
    const width = this.viewport.width;
    const height = this.viewport.height;
    const viewportRect: Rect = { x: 0, y: 0, width, height };
    const headroom = this.headroom();
    return clampCameraForComposition(
      camera,
      focal,
      supportBounds,
      width,
      height,
      {
        focalMinVisible:
          policy === "CONTAIN"
            ? Math.max(FOCAL_CONTAIN_MIN_VISIBLE, 0.995)
            : FOCAL_BLEED_MIN_VISIBLE,
        focalRect: viewportRect,
        supportRect: viewportRect,
        panLimitX: headroom.x,
        panLimitY: headroom.y,
      },
    );
  }

  private startPath(
    to: CameraState,
    behavior: CameraMove,
    scale: number,
  ): void {
    this.target = to;
    this.path = {
      from: { ...this.current },
      to,
      durationSec: Math.max(0.35, (TRAVEL_MS[behavior] ?? 1700) / 1000),
      elapsedSec: 0,
      behavior,
    };
    void scale;
  }

  private poseAtPath(elapsedSec: number): CameraState {
    const path = this.path;
    if (!path) return this.target;
    const u = clamp(elapsedSec / path.durationSec, 0, 1);
    if (u >= 1) return path.to;
    const e = smoothstep(u);
    return clampCameraState({
      x: lerp(path.from.x, path.to.x, e),
      y: lerp(path.from.y, path.to.y, e),
      zoom: lerp(path.from.zoom, path.to.zoom, e),
      rotate: lerp(path.from.rotate, path.to.rotate, e),
    });
  }

  aim(
    plan: CameraPlan,
    focal: Obb,
    audio: KineticAudioState,
    deltaSec: number,
    playing: boolean,
    policy: DisplayPolicy = "CONTAIN",
    safeRect?: Rect,
    supportBounds: Obb[] = [],
  ): CameraState {
    void safeRect;
    this.lastPolicy = policy;
    const behavior = plan.behavior;
    const destination = this.clampTarget(
      {
        x: plan.target.x,
        y: plan.target.y,
        zoom: plan.target.zoom,
        rotate: plan.target.rotate,
      },
      focal,
      supportBounds,
      policy,
    );

    const needsRetarget =
      this.path === null ||
      this.path.behavior !== behavior ||
      Math.abs(destination.x - this.path.to.x) > RETARGET_POS ||
      Math.abs(destination.y - this.path.to.y) > RETARGET_POS ||
      Math.abs(destination.zoom - this.path.to.zoom) > RETARGET_ZOOM ||
      Math.abs(destination.rotate - this.path.to.rotate) > RETARGET_ROTATE;

    if (needsRetarget) {
      this.startPath(destination, behavior, 1);
    } else {
      this.target = destination;
    }

    if (this.reducedMotion) {
      this.current = defaultCameraState();
      this.velocity = zeroVelocity();
      return this.getState();
    }

    if (!playing) {
      if (behavior === "hold") {
        // A held shot parked while paused sits exactly on its pose.
        this.current = destination;
        this.target = destination;
        this.velocity = zeroVelocity();
        this.path = null;
      }
      return this.getState();
    }

    const dt = clamp(deltaSec, 0, MAX_DELTA_SEC);
    if (dt <= 0) {
      return this.getState();
    }

    if (this.path) {
      this.path.elapsedSec = Math.min(
        this.path.durationSec,
        this.path.elapsedSec + dt,
      );
    }
    const basePose = this.poseAtPath(this.path?.elapsedSec ?? 0);

    const energy = this.audioEnergy(audio);
    const musicZoom =
      energy * AUDIO_ZOOM_GAIN + this.appliedTransient * AUDIO_TRANSIENT_ZOOM;

    const desired = this.clampTarget(
      {
        x: basePose.x,
        y: basePose.y,
        zoom: basePose.zoom + musicZoom,
        rotate: basePose.rotate,
      },
      focal,
      supportBounds,
      policy,
    );

    const bounded = boundStep(this.current, desired, this.velocity, dt);
    this.current = bounded.state;
    this.velocity = bounded.velocity;

    if (!Number.isFinite(this.current.x) || !Number.isFinite(this.current.y)) {
      this.reset();
    }
    return this.getState();
  }

  // Current base-motion target, exposed for diagnostics/tests.
  getTarget(): CameraState {
    return clampCameraState(this.target);
  }

  isTraveling(): boolean {
    if (!this.path) return false;
    return this.path.elapsedSec < this.path.durationSec;
  }

  getPolicy(): DisplayPolicy {
    return this.lastPolicy;
  }
}
