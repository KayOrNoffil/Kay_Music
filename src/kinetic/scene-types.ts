// Scene data model for KINETIC K2.4.
// Defines composed layers, measured shot bounds, camera targets, and the
// transition contract consumed by the controller and Canvas 2D renderer.

import type { CameraState } from "./camera.ts";
import type { DisplayPolicy } from "./display-policy.ts";
import type { Obb, Rect } from "./geometry.ts";
import type {
  KineticAudioState,
  KineticLine,
  KineticTrack,
  KineticTheme,
  KineticViewSize,
  PlacedWord,
} from "./kinetic-types.ts";
import type { CameraPlan, ShotBackdrop, ShotId } from "./shot-types.ts";

export type SceneLayerKind =
  | "atmosphere"
  | "depth"
  | "light"
  | "secondary"
  | "foreground";

export type SceneStrategy = ShotId;

export interface SceneRecipe {
  variant: string;
  lightX: number;
  lightY: number;
  lightRadius: number;
  depth: number;
  tint: string;
}

export interface SceneLayer {
  kind: SceneLayerKind;
  zIndex: number;              // drawing order, lower = behind
  opacity: number;             // 0..1
  words: PlacedWord[];         // empty for atmosphere/depth/light
  cameraParallax: number;      // 0 = fixed to screen, 1 = moves with camera
  background?: string;         // CSS color for atmosphere layer
  glow?: string;               // CSS color for light layer
  recipe?: SceneRecipe;
}

export type TransitionKind =
  | "none"
  | "cut"
  | "dissolve"
  | "push"
  | "scale_reveal"
  | "depth_crossfade";

export interface SceneTransition {
  kind: TransitionKind;
  progress: number;            // 0..1
  durationMs: number;
}

export interface SceneComposition {
  layers: SceneLayer[];
  camera: CameraState;
  cameraTarget: CameraState;
  cameraPlan: CameraPlan;
  background: string;          // top-level background color
  layoutId: string;            // shot id used
  shotId: ShotId | "EMPTY";
  focalBounds: Obb;
  focalVisible: number;
  focalPolicy: DisplayPolicy;
  safeRect: Rect;
  backdrop: ShotBackdrop | null;
  transition: SceneTransition;
  changedAt: number;
}

export interface ComposeInput {
  track: KineticTrack;
  activeLine: KineticLine | null;
  previousLine: KineticLine | null;
  nextLine: KineticLine | null;
  viewSize: KineticViewSize;
  theme: KineticTheme;
  audio?: KineticAudioState;
  measureText: (
    text: string,
    fontSize: number,
    fontFamily: string,
  ) => { width: number; height: number };
  reducedMotion: boolean;
  strategy?: SceneStrategy; // forced KAY shot, null = deterministic selection
  previousShot?: ShotId | null;
}
