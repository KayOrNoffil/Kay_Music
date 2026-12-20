// Deterministic transition families for KINETIC K2.4.
// A transition animates the outgoing and incoming shots, not one global fade.
// No random selection; pause/reduced motion are handled by the controller.

import type { TransitionKind } from "./scene-types.ts";
import type { ShotId } from "./shot-types.ts";

export const TRANSITION_KINDS = [
  "cut",
  "dissolve",
  "push",
  "scale_reveal",
  "depth_crossfade",
] as const;

export interface TransitionPlan {
  kind: Exclude<TransitionKind, "none">;
  durationMs: number;
}

export interface TransitionFrame {
  outgoing: {
    opacity: number;
    scale: number;
    translateX: number;
    translateY: number;
    rotate: number;
  };
  incoming: {
    opacity: number;
    scale: number;
    translateX: number;
    translateY: number;
    rotate: number;
  };
}

const DURATIONS: Record<Exclude<TransitionKind, "none">, number> = {
  cut: 120,
  dissolve: 340,
  push: 520,
  scale_reveal: 600,
  depth_crossfade: 680,
};

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

function hash(value: string): number {
  let result = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    result = Math.imul(result ^ value.charCodeAt(index), 16777619);
  }
  return result >>> 0;
}

export function selectTransition(
  previousShot: ShotId | null,
  nextShot: ShotId,
  energy: number,
): TransitionPlan {
  if (!previousShot) {
    return { kind: "cut", durationMs: DURATIONS.cut };
  }
  const pair = `${previousShot}|${nextShot}`;
  const strong = energy > 0.62;
  const quiet = energy < 0.2;
  const variant = hash(pair) % 3;

  let kind: Exclude<TransitionKind, "none">;
  if (strong && (nextShot === "WINDOW_CUT" || nextShot === "MONOLITH")) {
    kind = "push";
  } else if (quiet && (nextShot === "QUOTE" || nextShot === "LEDGER")) {
    kind = "depth_crossfade";
  } else if (previousShot === nextShot) {
    kind = "dissolve";
  } else if (variant === 0) {
    kind = "dissolve";
  } else if (variant === 1) {
    kind = "scale_reveal";
  } else {
    kind = "push";
  }
  return { kind, durationMs: DURATIONS[kind] };
}

export function transitionDurationMs(
  kind: Exclude<TransitionKind, "none">,
): number {
  return DURATIONS[kind];
}

export function transitionFrames(
  kind: TransitionKind,
  progress: number,
  viewportWidth: number,
  viewportHeight: number,
): TransitionFrame {
  const p = kind === "none" ? 1 : clamp01(progress);
  const identity = {
    opacity: 1,
    scale: 1,
    translateX: 0,
    translateY: 0,
    rotate: 0,
  };
  switch (kind) {
    case "cut": {
      const incoming = p >= 0.5;
      return {
        outgoing: { ...identity, opacity: incoming ? 0 : 1 },
        incoming: { ...identity, opacity: incoming ? 1 : 0 },
      };
    }
    case "push":
      return {
        outgoing: {
          ...identity,
          translateX: -p * viewportWidth * 0.58,
          opacity: 1,
        },
        incoming: {
          ...identity,
          translateX: (1 - p) * viewportWidth * 0.58,
          opacity: 1,
        },
      };
    case "scale_reveal":
      return {
        outgoing: {
          ...identity,
          scale: 1 + p * 0.16,
          opacity: 1 - p,
        },
        incoming: {
          ...identity,
          scale: 0.87 + p * 0.13,
          opacity: p,
        },
      };
    case "depth_crossfade":
      return {
        outgoing: {
          ...identity,
          scale: 1 - p * 0.15,
          translateY: p * viewportHeight * 0.012,
          opacity: 1 - p,
        },
        incoming: {
          ...identity,
          scale: 1.08 - p * 0.08,
          translateY: (1 - p) * -viewportHeight * 0.012,
          opacity: p,
        },
      };
    case "dissolve":
      return {
        outgoing: { ...identity, opacity: 1 - p },
        incoming: { ...identity, opacity: p },
      };
    case "none":
    default:
      return {
        outgoing: { ...identity, opacity: 0 },
        incoming: identity,
      };
  }
}

export function advanceTransitionProgress(
  progress: number,
  deltaSec: number,
  durationMs: number,
  playing: boolean,
  reducedMotion: boolean,
): number {
  if (reducedMotion) {
    return 1;
  }
  if (!playing || !Number.isFinite(deltaSec) || deltaSec <= 0) {
    return clamp01(progress);
  }
  const durationSec = Math.max(0.001, durationMs / 1000);
  return clamp01(progress + deltaSec / durationSec);
}
