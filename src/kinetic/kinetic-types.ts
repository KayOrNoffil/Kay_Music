// Kinetic data contract for K2.2.
// Provider-independent; depends only on existing Lyrics Engine and AudioFrame types.

export const TYPOGRAPHY_ROLES = [
  "display",
  "accent",
  "support",
  "whisper",
  "label",
  "echo",
] as const;

export type TypographyRole = (typeof TYPOGRAPHY_ROLES)[number];

export type KineticSource = "LIVE" | "DEMO";
export type KineticSyncMode = "LINE_SYNC" | "PLAIN" | "EMPTY";

export interface KineticWord {
  text: string;
  indexInLine: number;
  startMs?: number;        // undefined when no real word timestamp exists
  endMs?: number;
  durationMs?: number;
  source: "real" | "synthetic";
}

export interface KineticLine {
  index: number;
  text: string;
  startMs?: number;        // line start, genuinely available only in LINE_SYNC
  endMs?: number;
  words: KineticWord[];
}

export interface KineticTrack {
  trackId: string;
  /** Load-attempt id (optional; present for LIVE playback identity). */
  loadId?: number | null;
  /** Track path/URI (optional; used for collision-free identity). */
  trackPath?: string | null;
  trackName: string;
  artistName: string;
  albumName: string;
  durationMs?: number;
  source: KineticSource;
  syncMode: KineticSyncMode;
  hasRealWordSync: boolean;
  plain: string;
  lines: KineticLine[];
  activeLineIndex: number | null;
  updatedAt: number;
}

export interface KineticPlayback {
  source: KineticSource;
  playing: boolean;
  positionMs: number;
  durationMs?: number | null;
  error?: string | null;
}

export interface KineticAudioState {
  low: number;      // 0..1
  mid: number;      // 0..1
  high: number;     // 0..1
  rms: number;      // 0..1
  peak: number;     // 0..1
  // Slow musical envelope (0..1) used for atmosphere only. Updated with a
  // long time constant so it never chases per-frame audio noise.
  energy?: number;
  // Bounded amplitude-onset impulse (0..1) with decay. Not beat detection.
  transient?: number;
  updatedAt: number;
  // True when no AudioFrame arrived for longer than the stale threshold.
  stale?: boolean;
}

export interface KineticViewSize {
  width: number;
  height: number;
  dpr: number;
}

export interface KineticRenderInput {
  track: KineticTrack;
  playback: KineticPlayback;
  audio: KineticAudioState;
  viewSize: KineticViewSize;
  reducedMotion: boolean;
}

export interface PlacedWord {
  word: KineticWord;
  x: number;          // anchor position in scene coordinates
  y: number;
  fontSize: number;
  rotate: number;     // degrees
  scale: number;
  opacity: number;
  startMs?: number;
  endMs?: number;
  zIndex: number;
  role?: TypographyRole;
  align?: "left" | "center" | "right";
  textWidth?: number;  // measured width before scale, including tracking
  textHeight?: number; // measured height before scale
  fontFamily?: string;
  fontWeight?: number;
  letterSpacingEm?: number;
  fill?: string | null;
  stroke?: string | null;
  strokeWidthEm?: number;
  intentionalOverlap?: boolean;
  overlapGroup?: string;
  revealRank?: number;
}

export interface KineticLayoutResult {
  layoutId: string;   // CENTER | STACK | FLOW | HERO | DIAGONAL | COLUMN
  words: PlacedWord[];
}

// Per-word visual state computed from the word timeline (K2.8). All values are
// 0..1 factors; the renderer maps them onto bounded offsets only.
export interface WordVisualState {
  /** 0 = not arrived yet, 1 = fully arrived. */
  reveal: number;
  /** 0..1 emphasis for the word being sung right now. */
  active: number;
  /** 0..1 how long ago the word was sung (contrast falloff). */
  past: number;
}

import type { CameraState } from "./camera.ts";
import type { MotionClockState } from "./motion-clock.ts";
import type { SceneComposition } from "./scene-types.ts";

export interface KineticRenderState {
  track: KineticTrack;
  playback: KineticPlayback;
  audio: KineticAudioState;
  activeLine: KineticLine | null;
  placedWords: PlacedWord[];
  layoutId: string;
  changedAt: number;
  camera: CameraState;
  motionClock: MotionClockState;
  motionPreset: string | null;
  scene?: SceneComposition;
  previousScene?: SceneComposition | null;
  lineChangedAt?: number;
  lineAgeMs?: number;
  /** Per-word timeline of the active line (K2.8). */
  wordTimeline?: WordFrameLike | null;
  /** Per-word visual states, index-aligned with the active line's words. */
  wordStates?: WordVisualState[];
  /** Index of the word currently being sung, or null between words. */
  activeWordIndex?: number | null;
  /** Retiring scenes that are still receding into the background (K2.8). */
  retiringScenes?: RetiringScene[];
}

// Structural view of the word frame kept free of imports to avoid a cycle with
// word-timeline.ts. The concrete type lives there.
export interface WordFrameLike {
  mode: "REAL" | "SEQUENTIAL";
  timings: { index: number; startMs: number; endMs: number; source: "real" | "synthetic" }[];
  lineStartMs: number;
  lineEndMs: number;
  hasRealWords: boolean;
}

export interface RetiringScene {
  scene: SceneComposition;
  /** 0..1 progress of the recede-and-dissolve profile. */
  progress: number;
  /** 0..1 scene opacity at capture, used when the transition was cut short. */
  opacity: number;
}

export interface KineticTheme {
  accent: string;
  accentText?: string;
  background: string;
  surface: string;
  text: string;
  mutedText: string;
  glow: string;
  backgroundBottom?: string;
  vignetteMid?: string;
  vignetteEdge?: string;
  phraseShadowCore?: string;
  phraseShadowMid?: string;
  lightComposite?: string;
  glowComposite?: string;
  lightCoreAlpha?: number;
  lightMidAlpha?: number;
  wordGlowScale?: number;
}

export const KINETIC_LAYOUT_IDS = [
  "CENTER",
  "STACK",
  "FLOW",
  "HERO",
  "DIAGONAL",
  "COLUMN",
] as const;

export type KineticLayoutId = (typeof KINETIC_LAYOUT_IDS)[number];

export const DEFAULT_KINETIC_THEME: KineticTheme = {
  accent: "#a78bfa",
  accentText: "#a78bfa",
  background: "#07050d",
  surface: "#0d0819",
  text: "#f5f3ff",
  mutedText: "#ddd6fe",
  glow: "rgba(167,139,250,0.30)",
  backgroundBottom: "#040308",
  vignetteMid: "rgba(0,0,0,0.12)",
  vignetteEdge: "rgba(0,0,0,0.68)",
  phraseShadowCore: "rgba(0,0,0,0.30)",
  phraseShadowMid: "rgba(0,0,0,0.12)",
  lightComposite: "screen",
  glowComposite: "screen",
  lightCoreAlpha: 0.26,
  lightMidAlpha: 0.11,
  wordGlowScale: 1,
};
