// KINETIC V2.0 — persisted host options that the reference engine can apply.
//
// These values mirror reference-engine.html. The engine's `glitch` theme is
// intentionally excluded: `pickTheme()` ignores it as a fixed theme and falls
// back to a random theme set, so exposing it would be a dead control.

export const KINETIC_V2_TRANSITIONS = [
  "mixed",
  "slam",
  "drop",
  "zoom",
  "spin",
  "fade",
  "wipe",
  "rise",
  "pop",
  "collide",
  "gravity",
  "flip",
  "swing",
  "stretch",
  "squash",
  "rubber",
  "skew",
  "fly",
  "orbit",
  "split",
  "iris",
  "cascade",
  "wave",
] as const;

export const KINETIC_V2_LAYOUTS = [
  "auto",
  "classic",
  "zigzag",
  "cross",
  "frame",
  "tower",
  "chaos",
  "stack",
  "hero",
  "scatter",
  "diag",
  "center",
  "flow",
  "stair",
  "column",
  "split",
  "grid",
  "arc",
  "pyramid",
  "initial",
  "caps",
  "climb",
  "wave",
  "sandwich",
  "billboard",
  "spiral",
  "corner",
  "echo",
  "mirror",
  "quote",
  "typewriter",
  "headline",
  "pillars",
  "banners",
  "fan",
  "ransom",
  "tilt",
  "bookends",
  "diamond",
  "ring",
] as const;

export const KINETIC_V2_CAMERAS = [
  "auto",
  "follow",
  "stream",
  "tiktok",
  "subtle",
  "off",
] as const;

export type KineticV2Transition = (typeof KINETIC_V2_TRANSITIONS)[number];
export type KineticV2Layout = (typeof KINETIC_V2_LAYOUTS)[number];
export type KineticV2Camera = (typeof KINETIC_V2_CAMERAS)[number];

export interface KineticV2Settings {
  transition: KineticV2Transition;
  layout: KineticV2Layout;
  camera: KineticV2Camera;
  chaos: number;
  react: number;
  carry: boolean;
  reduceMotion: boolean;
  /** Seasonal winter composition: tree, snowfall and snow on the typography. */
  winterEnabled: boolean;
  winterSnowfall: number;
  winterAccumulation: number;
  winterCameraSensitivity: number;
  winterTreeVisible: boolean;
  winterLighting: number;
}

export function createDefaultKineticV2Settings(): KineticV2Settings {
  return {
    transition: "mixed",
    layout: "auto",
    camera: "auto",
    chaos: 0.35,
    react: 0.65,
    carry: true,
    reduceMotion: false,
    winterEnabled: false,
    winterSnowfall: 0.6,
    winterAccumulation: 0.6,
    winterCameraSensitivity: 0.6,
    winterTreeVisible: true,
    winterLighting: 0.5,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function clampNumber(
  value: unknown,
  fallback: number,
  min: number,
  max: number,
): number {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.min(max, Math.max(min, value))
    : fallback;
}

function isOneOf<T extends string>(
  values: readonly T[],
  value: unknown,
): value is T {
  return typeof value === "string" && (values as readonly string[]).includes(value);
}

/** Validate a persisted V2 document without ever letting bad data reach the iframe. */
export function sanitizeKineticV2Settings(
  input: unknown,
): KineticV2Settings {
  const defaults = createDefaultKineticV2Settings();
  if (!isRecord(input)) {
    return defaults;
  }
  return {
    transition: isOneOf(KINETIC_V2_TRANSITIONS, input.transition)
      ? input.transition
      : defaults.transition,
    layout: isOneOf(KINETIC_V2_LAYOUTS, input.layout)
      ? input.layout
      : defaults.layout,
    camera: isOneOf(KINETIC_V2_CAMERAS, input.camera)
      ? input.camera
      : defaults.camera,
    chaos: clampNumber(input.chaos, defaults.chaos, 0, 1),
    react: clampNumber(input.react, defaults.react, 0, 2),
    carry:
      typeof input.carry === "boolean" ? input.carry : defaults.carry,
    reduceMotion:
      typeof input.reduceMotion === "boolean"
        ? input.reduceMotion
        : defaults.reduceMotion,
    winterEnabled:
      typeof input.winterEnabled === "boolean"
        ? input.winterEnabled
        : defaults.winterEnabled,
    winterSnowfall: clampNumber(
      input.winterSnowfall,
      defaults.winterSnowfall,
      0,
      1,
    ),
    winterAccumulation: clampNumber(
      input.winterAccumulation,
      defaults.winterAccumulation,
      0,
      1,
    ),
    winterCameraSensitivity: clampNumber(
      input.winterCameraSensitivity,
      defaults.winterCameraSensitivity,
      0,
      1,
    ),
    winterTreeVisible:
      typeof input.winterTreeVisible === "boolean"
        ? input.winterTreeVisible
        : defaults.winterTreeVisible,
    winterLighting: clampNumber(
      input.winterLighting,
      defaults.winterLighting,
      0,
      1,
    ),
  };
}
