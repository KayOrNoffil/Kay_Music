// Shot vocabulary for KINETIC K2.5b.
// These are KAY-native compositions, not a port of the reference layouts.
// Every shot is measured, collision-aware, deterministic, and keeps essential
// lyric content strictly inside the viewport (CONTAIN only).

import type { CameraState } from "./camera.ts";
import type { DisplayPolicy } from "./display-policy.ts";
import type { LineContext } from "./line-context.ts";
import type { Obb } from "./geometry.ts";
import type {
  KineticLine,
  KineticTheme,
  KineticViewSize,
  PlacedWord,
} from "./kinetic-types.ts";

export const SHOT_IDS = [
  "MONOLITH",
  "LEDGER",
  "CONVEYOR",
  "SHAFT",
  "ORBIT",
  "QUOTE",
  "WINDOW_CUT",
  "STREAM",
  "TYPEWRITER",
  "ECHO",
  "PILLARS",
  "BANNERS",
  "TILT",
] as const;

export type ShotId = (typeof SHOT_IDS)[number];

// Distinguishable camera behaviors. "hold" is deliberate stillness; "follow"
// pans toward the focal group; "dolly" pushes in/out; "open" widens the view;
// "crane" travels vertically; "stream" follows a directional composition path.
// These are not aliases: each produces a meaningfully different target.
export type CameraMove =
  | "settle"
  | "pan"
  | "push"
  | "drift"
  | "follow"
  | "dolly"
  | "open"
  | "crane"
  | "stream"
  | "hold";

export interface CameraPlan {
  behavior: CameraMove;
  target: CameraState;
  driftX: number;
  driftY: number;
}

export interface ShotBackdrop {
  variant: ShotId;
  lightX: number;
  lightY: number;
  lightRadius: number;
  depth: number;
  tint: string;
}

export interface ShotPlan {
  id: ShotId;
  viewport: { width: number; height: number };
  units: PlacedWord[];
  focal: PlacedWord;
  focalBounds: Obb;
  focalVisible: number;
  camera: CameraPlan;
  backdrop: ShotBackdrop;
  safeRect: { x: number; y: number; width: number; height: number };
  focalPolicy: DisplayPolicy;
  valid: boolean;
  fallback: boolean;
  issues: string[];
}

export interface ShotBuildInput {
  line: KineticLine;
  viewSize: KineticViewSize;
  measureText: (
    text: string,
    fontSize: number,
    fontFamily: string,
  ) => { width: number; height: number };
  labelText: string;
  theme: KineticTheme;
  reducedMotion: boolean;
}

export interface ShotDirectionInput extends ShotBuildInput {
  trackId: string;
  energy: number;
  previousShot: ShotId | null;
  forcedShot?: ShotId;
  previousLine?: KineticLine | null;
  nextLine?: KineticLine | null;
  lineContext?: LineContext | null;
}

export const LEGACY_SHOT_MAP: Record<string, ShotId> = {
  HERO: "MONOLITH",
  FLOW: "CONVEYOR",
  NEGATIVE_SPACE: "QUOTE",
  CENTER: "LEDGER",
  STACK: "SHAFT",
  COLUMN: "SHAFT",
  DIAGONAL: "ORBIT",
};

// New shots introduced in K2.5b, mapped from legacy layout ids where a close
// semantic match exists. Unknown legacy ids fall back to deterministic selection.
export const LEGACY_SHOT_MAP_EXTRA: Record<string, ShotId> = {
  STREAM: "STREAM",
  TYPEWRITER: "TYPEWRITER",
  ECHO: "ECHO",
  PILLARS: "PILLARS",
  BANNERS: "BANNERS",
  TILT: "TILT",
};
