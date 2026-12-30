// D8 — Creative Mode settings, presets, palette resolution and DOM token
// application. Pure logic (no React); DOM application is isolated at the end.
// Persisted separately from kay_appearance_v1 so Everyday appearance stays
// untouched.

import { SHOT_IDS, type ShotId } from "../../kinetic/shot-types.ts";
import {
  createDefaultKineticV2Settings,
  sanitizeKineticV2Settings,
  type KineticV2Settings,
} from "../../kinetic-v2/kinetic-v2-options.ts";
import {
  deriveAccentTokens,
  hexToRgb,
  mixHex,
  normalizeAccentHex,
  type AppearanceSettings,
  type ThemeName,
} from "../appearance.ts";
import { applyAppearanceToDocument } from "../theme-engine.ts";
import type { AlbumPalette } from "./album-palette.ts";

export const CREATIVE_SCHEMA_VERSION = 1 as const;
export const CREATIVE_STORAGE_KEY = "kay_creative_v1";

export const EXPERIENCE_MODES = ["everyday", "creative"] as const;
export type ExperienceMode = (typeof EXPERIENCE_MODES)[number];

export const EVERYDAY_VIEWS = [
  "player",
  "lyrics",
  "library",
  "search",
  "playlists",
] as const;
export type EverydayView = (typeof EVERYDAY_VIEWS)[number];

export const CREATIVE_PRESET_IDS = [
  "kay-original",
  "midnight",
  "aurora",
  "minimal",
  "album-colors",
] as const;
export type CreativePresetId = (typeof CREATIVE_PRESET_IDS)[number];

export const CREATIVE_PALETTE_MODES = ["preset", "album", "manual"] as const;
export type CreativePaletteMode = (typeof CREATIVE_PALETTE_MODES)[number];

/** KINETIC visual engine selection. V1 remains the default. */
export const KINETIC_ENGINES = ["v1", "v2"] as const;
export type KineticEngineId = (typeof KINETIC_ENGINES)[number];

export interface CreativeSettings {
  schemaVersion: typeof CREATIVE_SCHEMA_VERSION;
  mode: ExperienceMode;
  lastEverydayView: EverydayView;
  preset: CreativePresetId;
  palette: CreativePaletteMode;
  manualColor: string;
  pinnedColor: string | null;
  atmosphere: number;
  wordGlow: number;
  reduceMotion: boolean;
  scenePin: ShotId | null;
  workspaceCollapsed: boolean;
  /** Independent KINETIC engine selector (V1 / V2.0). */
  kineticEngine: KineticEngineId;
  /**
   * V2-only controls. Kept separate from the V1 scene, atmosphere and motion
   * fields so switching engines never overwrites the other engine's setup.
   */
  kineticV2: KineticV2Settings;
}

export interface CreativePresetDefinition {
  id: CreativePresetId;
  label: string;
  description: string;
  /** Primary tint for this preset (or fallback for Album Colors). */
  color: string;
  /** Optional primary adjusted for light everyday UI accents. */
  lightColor?: string;
  deep: string;
  secondary: string;
  /** "theme" keeps the app's dark/light backgrounds, "fixed" is cinematic dark, "adaptive" tints the active theme with the album color. */
  base: "theme" | "fixed" | "adaptive";
  background?: string;
  surface?: string;
  backgroundBottom?: string;
  text?: string;
  mutedText?: string;
  vignetteMid?: string;
  vignetteEdge?: string;
  phraseShadowCore?: string;
  phraseShadowMid?: string;
  lightComposite?: string;
  glowComposite?: string;
  glowScale: number;
  lightCoreAlpha: number;
  lightMidAlpha: number;
  wordGlowScale: number;
}

export const CREATIVE_PRESETS: readonly CreativePresetDefinition[] = [
  {
    id: "kay-original",
    label: "KAY Original",
    description:
      "Базовый характер KAY: фиолетовый акцент, мягкий свет и живая камера.",
    color: "#A78BFA",
    deep: "#6D28D9",
    secondary: "#38BDF8",
    base: "theme",
    glowScale: 1,
    lightCoreAlpha: 0.26,
    lightMidAlpha: 0.11,
    wordGlowScale: 1,
  },
  {
    id: "midnight",
    label: "Midnight",
    description:
      "Глубокий синий фон, сдержанный свет и холодный контраст.",
    color: "#60A5FA",
    deep: "#1D4ED8",
    secondary: "#818CF8",
    base: "fixed",
    background: "#030711",
    surface: "#06101F",
    backgroundBottom: "#01040A",
    text: "#EEF4FF",
    mutedText: "#A9BCDA",
    vignetteMid: "rgba(1, 4, 12, 0.18)",
    vignetteEdge: "rgba(0, 2, 8, 0.84)",
    phraseShadowCore: "rgba(0, 4, 16, 0.42)",
    phraseShadowMid: "rgba(0, 4, 16, 0.18)",
    lightComposite: "screen",
    glowComposite: "screen",
    glowScale: 0.75,
    lightCoreAlpha: 0.2,
    lightMidAlpha: 0.08,
    wordGlowScale: 0.8,
  },
  {
    id: "aurora",
    label: "Aurora",
    description:
      "Изумрудно-бирюзовая атмосфера с малиновым контрусветом.",
    color: "#2DD4BF",
    deep: "#0F766E",
    secondary: "#F472B6",
    base: "fixed",
    background: "#03100F",
    surface: "#07201E",
    backgroundBottom: "#010807",
    text: "#ECFFFB",
    mutedText: "#A7D8D2",
    vignetteMid: "rgba(0, 10, 10, 0.22)",
    vignetteEdge: "rgba(0, 6, 7, 0.84)",
    phraseShadowCore: "rgba(0, 8, 8, 0.45)",
    phraseShadowMid: "rgba(0, 8, 8, 0.18)",
    lightComposite: "screen",
    glowComposite: "screen",
    glowScale: 1.15,
    lightCoreAlpha: 0.32,
    lightMidAlpha: 0.15,
    wordGlowScale: 1.25,
  },
  {
    id: "minimal",
    label: "Minimal",
    description:
      "Монохром без лишнего свечения: текст и форма на первом плане.",
    color: "#E4E4E7",
    lightColor: "#3F3F46",
    deep: "#A1A1AA",
    secondary: "#A1A1AA",
    base: "theme",
    glowScale: 0.45,
    lightCoreAlpha: 0.1,
    lightMidAlpha: 0.035,
    wordGlowScale: 0.35,
  },
  {
    id: "album-colors",
    label: "Album Colors",
    description:
      "Палитра берётся из обложки текущего альбома; при недоступности — безопасный цветовой fallback.",
    color: "#A78BFA",
    deep: "#6D28D9",
    secondary: "#38BDF8",
    base: "adaptive",
    glowScale: 1,
    lightCoreAlpha: 0.25,
    lightMidAlpha: 0.1,
    wordGlowScale: 1,
  },
];

const PRESET_BY_ID = new Map<CreativePresetId, CreativePresetDefinition>(
  CREATIVE_PRESETS.map((preset) => [preset.id, preset]),
);

export function getCreativePreset(
  id: CreativePresetId,
): CreativePresetDefinition {
  return PRESET_BY_ID.get(id) ?? CREATIVE_PRESETS[0];
}

export function createDefaultCreativeSettings(): CreativeSettings {
  return {
    schemaVersion: CREATIVE_SCHEMA_VERSION,
    mode: "everyday",
    lastEverydayView: "player",
    preset: "kay-original",
    palette: "preset",
    manualColor: "#A78BFA",
    pinnedColor: null,
    atmosphere: 1,
    wordGlow: 1,
    reduceMotion: false,
    scenePin: null,
    workspaceCollapsed: false,
    kineticEngine: "v1",
    kineticV2: createDefaultKineticV2Settings(),
  };
}

export const DEFAULT_CREATIVE_SETTINGS: CreativeSettings =
  createDefaultCreativeSettings();

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function clampNumber(
  value: unknown,
  fallback: number,
  min: number,
  max: number,
): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return fallback;
  }
  return Math.min(max, Math.max(min, Math.round(value * 100) / 100));
}

export function isExperienceMode(value: unknown): value is ExperienceMode {
  return (
    typeof value === "string" &&
    (EXPERIENCE_MODES as readonly string[]).includes(value)
  );
}

export function isEverydayView(value: unknown): value is EverydayView {
  return (
    typeof value === "string" &&
    (EVERYDAY_VIEWS as readonly string[]).includes(value)
  );
}

export function isKineticEngineId(value: unknown): value is KineticEngineId {
  return (
    typeof value === "string" &&
    (KINETIC_ENGINES as readonly string[]).includes(value)
  );
}

export function isCreativePresetId(value: unknown): value is CreativePresetId {
  return (
    typeof value === "string" &&
    (CREATIVE_PRESET_IDS as readonly string[]).includes(value)
  );
}

export function isCreativePaletteMode(
  value: unknown,
): value is CreativePaletteMode {
  return (
    typeof value === "string" &&
    (CREATIVE_PALETTE_MODES as readonly string[]).includes(value)
  );
}

export function isShotId(value: unknown): value is ShotId {
  return (
    typeof value === "string" &&
    (SHOT_IDS as readonly string[]).includes(value)
  );
}

/** Validate an unknown persisted document; invalid values fall back safely. */
export function sanitizeCreativeSettings(input: unknown): CreativeSettings {
  const defaults = createDefaultCreativeSettings();
  if (!isRecord(input) || input.schemaVersion !== CREATIVE_SCHEMA_VERSION) {
    return defaults;
  }

  const mode = isExperienceMode(input.mode) ? input.mode : defaults.mode;
  const lastEverydayView = isEverydayView(input.lastEverydayView)
    ? input.lastEverydayView
    : defaults.lastEverydayView;
  const preset = isCreativePresetId(input.preset)
    ? input.preset
    : defaults.preset;
  const palette = isCreativePaletteMode(input.palette)
    ? input.palette
    : defaults.palette;
  const manualColor =
    normalizeAccentHex(input.manualColor) ?? defaults.manualColor;
  const pinnedColor =
    input.pinnedColor === null
      ? null
      : (normalizeAccentHex(input.pinnedColor) ?? defaults.pinnedColor);
  const scenePin = input.scenePin === null
    ? null
    : isShotId(input.scenePin)
      ? input.scenePin
      : defaults.scenePin;
  // Before V2 had its own motion field it used the shared V1 value. Carry that
  // effective value once when migrating an older document; after migration the
  // two fields are independent.
  const kineticV2 = sanitizeKineticV2Settings(
    isRecord(input.kineticV2)
      ? input.kineticV2
      : { reduceMotion: input.reduceMotion === true },
  );

  // If a preset that relies on album colors is restored together with a stale
  // manual/preset mode, keep the explicit palette mode the user saved.
  return {
    schemaVersion: CREATIVE_SCHEMA_VERSION,
    mode,
    lastEverydayView,
    preset,
    palette,
    manualColor,
    pinnedColor,
    atmosphere: clampNumber(input.atmosphere, defaults.atmosphere, 0.4, 1.6),
    wordGlow: clampNumber(input.wordGlow, defaults.wordGlow, 0, 2),
    reduceMotion: input.reduceMotion === true,
    scenePin,
    workspaceCollapsed:
      typeof input.workspaceCollapsed === "boolean"
        ? input.workspaceCollapsed
        : defaults.workspaceCollapsed,
    kineticEngine: isKineticEngineId(input.kineticEngine)
      ? input.kineticEngine
      : defaults.kineticEngine,
    kineticV2,
  };
}

/** Apply a preset while keeping manual palettes (or switching album colors). */
export function selectCreativePreset(
  settings: CreativeSettings,
  preset: CreativePresetId,
): CreativeSettings {
  let palette = settings.palette;
  if (preset === "album-colors") {
    palette = "album";
  } else if (settings.palette === "album") {
    palette = "preset";
  }
  return sanitizeCreativeSettings({ ...settings, preset, palette });
}

export function resolvePresetColor(
  preset: CreativePresetDefinition,
  theme: ThemeName,
): string {
  if (theme === "light" && preset.lightColor) {
    return preset.lightColor;
  }
  return preset.color;
}

export type CreativePaletteSource =
  | "preset"
  | "manual"
  | "album"
  | "fallback"
  | "pinned";

export interface CreativePrimaryResolution {
  primary: string;
  secondary: string;
  source: CreativePaletteSource;
}

export function resolveCreativePrimary(
  settings: CreativeSettings,
  theme: ThemeName,
  albumPalette?: AlbumPalette | null,
): CreativePrimaryResolution {
  const preset = getCreativePreset(settings.preset);
  const presetPrimary = resolvePresetColor(preset, theme);
  const presetSecondary = preset.secondary;

  if (settings.pinnedColor) {
    return {
      primary: settings.pinnedColor,
      secondary: mixHex(settings.pinnedColor, presetSecondary, 0.45),
      source: "pinned",
    };
  }

  if (settings.palette === "manual") {
    const manual =
      normalizeAccentHex(settings.manualColor) ?? presetPrimary;
    return {
      primary: manual,
      secondary: mixHex(manual, presetSecondary, 0.45),
      source: "manual",
    };
  }

  if (settings.palette === "album") {
    if (albumPalette) {
      return {
        primary: albumPalette.primary,
        secondary: albumPalette.secondary,
        source: albumPalette.source === "artwork" ? "album" : "fallback",
      };
    }
    return {
      primary: presetPrimary,
      secondary: presetSecondary,
      source: "fallback",
    };
  }

  return {
    primary: presetPrimary,
    secondary: presetSecondary,
    source: "preset",
  };
}

function rgbaHex(hex: string, alpha: number): string {
  const rgb = hexToRgb(hex);
  const safeAlpha = Math.min(1, Math.max(0, alpha));
  if (!rgb) {
    return `rgba(167, 139, 250, ${safeAlpha})`;
  }
  return `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${safeAlpha})`;
}

function isDarkPreset(preset: CreativePresetDefinition): boolean {
  return preset.base === "fixed";
}

export interface CreativeVisualResolution {
  primary: string;
  secondary: string;
  source: CreativePaletteSource;
  preset: CreativePresetDefinition;
  /** True when the canvas background is dark regardless of appearance theme. */
  darkCanvas: boolean;
  cssVars: Record<string, string>;
}

const VISUAL_VAR_NAMES = [
  "--visual-bg-top",
  "--visual-bg-mid",
  "--visual-bg-bottom",
  "--visual-glow-1",
  "--visual-glow-2",
  "--visual-glow-3",
  "--visual-vignette-mid",
  "--visual-vignette-edge",
  "--visual-particle",
  "--visual-grid-primary",
  "--visual-grid-secondary",
  "--visual-ring",
  "--visual-core",
  "--visual-core-ring",
  "--visual-wave",
  "--visual-lyrics-grid-primary",
  "--visual-lyrics-grid-secondary",
  "--visual-lyrics-arc",
  "--visual-kinetic-background",
  "--visual-kinetic-surface",
  "--visual-kinetic-background-bottom",
  "--visual-kinetic-text",
  "--visual-kinetic-muted-text",
  "--visual-kinetic-tint",
  "--visual-kinetic-accent-text",
  "--visual-kinetic-glow",
  "--visual-kinetic-vignette-mid",
  "--visual-kinetic-vignette-edge",
  "--visual-kinetic-phrase-shadow-core",
  "--visual-kinetic-phrase-shadow-mid",
  "--visual-kinetic-light-composite",
  "--visual-kinetic-glow-composite",
  "--visual-kinetic-light-core-alpha",
  "--visual-kinetic-light-mid-alpha",
  "--visual-kinetic-word-glow-scale",
] as const;

const PANEL_VAR_NAMES = [
  "--creative-panel-bg",
  "--creative-panel-surface",
  "--creative-panel-text",
  "--creative-panel-text-strong",
  "--creative-panel-muted",
  "--creative-panel-border",
  "--creative-panel-track",
  "--creative-panel-accent",
  "--creative-panel-accent-strong",
  "--creative-dock-bg",
  "--creative-dock-surface",
  "--creative-dock-text",
  "--creative-dock-text-strong",
  "--creative-dock-text-muted",
  "--creative-dock-border",
  "--creative-dock-track",
  "--creative-dock-accent",
  "--creative-dock-accent-strong",
] as const;

const ACCENT_VAR_NAMES = Object.keys(
  deriveAccentTokens("#A78BFA", "dark"),
) as string[];

export const CREATIVE_OVERRIDE_VARS: readonly string[] = Array.from(
  new Set<string>([
    ...ACCENT_VAR_NAMES,
    ...VISUAL_VAR_NAMES,
    ...PANEL_VAR_NAMES,
  ]),
);

/**
 * Resolve all CSS/visual tokens for the active Creative settings.
 * Does not touch the DOM. Used both for applying styles and in tests.
 */
export function resolveCreativeVisuals(
  settings: CreativeSettings,
  theme: ThemeName,
  albumPalette?: AlbumPalette | null,
): CreativeVisualResolution {
  const preset = getCreativePreset(settings.preset);
  const { primary, secondary, source } = resolveCreativePrimary(
    settings,
    theme,
    albumPalette,
  );
  const accent = deriveAccentTokens(primary, theme, preset.deep);
  const darkCanvas =
    isDarkPreset(preset) ||
    (preset.base === "theme" && theme === "dark") ||
    (preset.base === "adaptive" && theme === "dark");

  const atmosphere = settings.atmosphere;
  const glowScale = preset.glowScale * atmosphere;
  const cssVars: Record<string, string> = { ...accent };

  // ----- Canvas palette -----
  const lightTheme = theme === "light";
  const effectiveDark = darkCanvas;
  const bgBaseTop = effectiveDark ? "#07050D" : "#FBF9FF";
  const bgBaseMid = effectiveDark ? "#0D0819" : "#F2EEF9";
  const bgBaseBottom = effectiveDark ? "#040308" : "#E7E0F2";

  if (preset.base === "fixed") {
    cssVars["--visual-bg-top"] = preset.background ?? bgBaseTop;
    cssVars["--visual-bg-mid"] = preset.surface ?? bgBaseMid;
    cssVars["--visual-bg-bottom"] = preset.backgroundBottom ?? bgBaseBottom;
    cssVars["--visual-vignette-mid"] =
      preset.vignetteMid ?? "rgba(0, 0, 0, 0.14)";
    cssVars["--visual-vignette-edge"] =
      preset.vignetteEdge ?? "rgba(0, 0, 0, 0.78)";
  } else if (preset.base === "adaptive") {
    const tint = effectiveDark ? 0.16 : 0.12;
    cssVars["--visual-bg-top"] = mixHex(bgBaseTop, primary, tint);
    cssVars["--visual-bg-mid"] = mixHex(bgBaseMid, primary, tint * 0.9);
    cssVars["--visual-bg-bottom"] = mixHex(bgBaseBottom, primary, tint * 0.7);
    cssVars["--visual-vignette-mid"] = effectiveDark
      ? "rgba(0, 0, 0, 0.12)"
      : "rgba(60, 48, 92, 0.03)";
    cssVars["--visual-vignette-edge"] = effectiveDark
      ? "rgba(0, 0, 0, 0.72)"
      : "rgba(60, 48, 92, 0.13)";
  }

  cssVars["--visual-glow-1"] = rgbaHex(
    primary,
    (effectiveDark ? 0.3 : 0.18) * glowScale,
  );
  cssVars["--visual-glow-2"] = rgbaHex(
    secondary,
    (effectiveDark ? 0.16 : 0.12) * glowScale,
  );
  cssVars["--visual-glow-3"] = rgbaHex(
    mixHex(primary, "#FFFFFF", 0.25),
    (effectiveDark ? 0.07 : 0.08) * glowScale,
  );
  cssVars["--visual-particle"] = rgbaHex(
    mixHex(primary, "#FFFFFF", effectiveDark ? 0.4 : 0.15),
    effectiveDark ? 0.8 : 0.55,
  );
  cssVars["--visual-grid-primary"] = rgbaHex(
    mixHex(primary, secondary, 0.35),
    effectiveDark ? 0.75 : 0.55,
  );
  cssVars["--visual-grid-secondary"] = rgbaHex(
    primary,
    effectiveDark ? 0.65 : 0.5,
  );
  cssVars["--visual-ring"] = rgbaHex(
    mixHex(primary, "#FFFFFF", 0.35),
    effectiveDark ? 0.78 : 0.55,
  );
  cssVars["--visual-core"] = effectiveDark
    ? rgbaHex(mixHex(preset.background ?? bgBaseTop, primary, 0.12), 0.92)
    : "rgba(255, 255, 255, 0.92)";
  cssVars["--visual-core-ring"] = rgbaHex(
    mixHex(primary, "#FFFFFF", effectiveDark ? 0.6 : 0.2),
    effectiveDark ? 0.78 : 0.5,
  );
  cssVars["--visual-wave"] = rgbaHex(
    mixHex(primary, "#FFFFFF", 0.4),
    effectiveDark ? 0.82 : 0.68,
  );
  cssVars["--visual-lyrics-grid-primary"] = rgbaHex(
    mixHex(primary, secondary, 0.35),
    effectiveDark ? 0.55 : 0.4,
  );
  cssVars["--visual-lyrics-grid-secondary"] = rgbaHex(
    primary,
    effectiveDark ? 0.5 : 0.38,
  );
  cssVars["--visual-lyrics-arc"] = rgbaHex(
    mixHex(primary, "#FFFFFF", 0.3),
    effectiveDark ? 0.68 : 0.48,
  );

  // ----- KINETIC palette / text / light -----
  const kineticText = preset.base === "fixed"
    ? preset.text ?? "#F5F3FF"
    : effectiveDark
      ? "#F5F3FF"
      : "#1B1628";
  const kineticMuted = preset.base === "fixed"
    ? preset.mutedText ?? "#DDD6FE"
    : effectiveDark
      ? "#DDD6FE"
      : "#443D57";
  const kineticBackground = preset.base === "fixed"
    ? preset.background ?? bgBaseTop
    : preset.base === "adaptive"
      ? cssVars["--visual-bg-top"]
      : undefined;
  const kineticSurface = preset.base === "fixed"
    ? preset.surface ?? bgBaseMid
    : preset.base === "adaptive"
      ? cssVars["--visual-bg-mid"]
      : undefined;
  const kineticBottom = preset.base === "fixed"
    ? preset.backgroundBottom ?? bgBaseBottom
    : preset.base === "adaptive"
      ? cssVars["--visual-bg-bottom"]
      : undefined;

  if (kineticBackground) {
    cssVars["--visual-kinetic-background"] = kineticBackground;
  }
  if (kineticSurface) {
    cssVars["--visual-kinetic-surface"] = kineticSurface;
  }
  if (kineticBottom) {
    cssVars["--visual-kinetic-background-bottom"] = kineticBottom;
  }
  if (preset.base !== "theme") {
    cssVars["--visual-kinetic-text"] = kineticText;
    cssVars["--visual-kinetic-muted-text"] = kineticMuted;
  }

  const kineticAccentText = effectiveDark
    ? mixHex(primary, "#FFFFFF", preset.base === "theme" ? 0.33 : 0.28)
    : accent["--color-accent-strong"];

  cssVars["--visual-kinetic-tint"] = primary;
  cssVars["--visual-kinetic-accent-text"] = kineticAccentText;
  cssVars["--visual-kinetic-glow"] = rgbaHex(
    primary,
    (effectiveDark ? 0.26 : 0.18) * atmosphere,
  );

  if (preset.base === "fixed") {
    cssVars["--visual-kinetic-vignette-mid"] =
      preset.vignetteMid ?? "rgba(0, 0, 0, 0.14)";
    cssVars["--visual-kinetic-vignette-edge"] =
      preset.vignetteEdge ?? "rgba(0, 0, 0, 0.78)";
    cssVars["--visual-kinetic-phrase-shadow-core"] =
      preset.phraseShadowCore ?? "rgba(0, 0, 0, 0.3)";
    cssVars["--visual-kinetic-phrase-shadow-mid"] =
      preset.phraseShadowMid ?? "rgba(0, 0, 0, 0.12)";
    cssVars["--visual-kinetic-light-composite"] =
      preset.lightComposite ?? "screen";
    cssVars["--visual-kinetic-glow-composite"] =
      preset.glowComposite ?? "screen";
  } else if (preset.base === "adaptive") {
    cssVars["--visual-kinetic-vignette-mid"] = effectiveDark
      ? "rgba(0, 0, 0, 0.12)"
      : "rgba(60, 48, 92, 0.04)";
    cssVars["--visual-kinetic-vignette-edge"] = effectiveDark
      ? "rgba(0, 0, 0, 0.7)"
      : "rgba(60, 48, 92, 0.16)";
  }

  const lightFactor = effectiveDark ? 1 : 0.72;
  const glowFactor = effectiveDark ? 1 : 0.55;
  cssVars["--visual-kinetic-light-core-alpha"] = String(
    Math.min(0.8, preset.lightCoreAlpha * lightFactor * atmosphere),
  );
  cssVars["--visual-kinetic-light-mid-alpha"] = String(
    Math.min(0.5, preset.lightMidAlpha * lightFactor * atmosphere),
  );
  cssVars["--visual-kinetic-word-glow-scale"] = String(
    Math.min(3, preset.wordGlowScale * glowFactor * settings.wordGlow),
  );

  // ----- Creative panels + bottom dock -----
  const panelDark = effectiveDark || (!lightTheme && preset.base === "theme");
  const panelBg = panelDark
    ? rgbaHex(mixHex(preset.background ?? "#090617", primary, 0.08), 0.9)
    : rgbaHex(mixHex("#FFFFFF", primary, 0.05), 0.94);
  const panelSurface = panelDark
    ? rgbaHex(mixHex(preset.surface ?? "#171226", primary, 0.12), 0.72)
    : rgbaHex(mixHex("#F7F5FB", primary, 0.08), 0.92);
  const panelText = panelDark ? "#F5F3FF" : "#1B1628";
  const panelStrong = panelDark ? "#EDE9FE" : "#221C33";
  const panelMuted = panelDark ? "#C4B7E6" : "#4F4863";
  const panelBorder = rgbaHex(
    mixHex(primary, panelDark ? "#FFFFFF" : "#000000", panelDark ? 0.25 : 0.1),
    0.22,
  );
  const panelTrack = rgbaHex(
    mixHex(primary, panelDark ? "#FFFFFF" : "#000000", 0.3),
    0.16,
  );
  const panelAccent = panelDark
    ? mixHex(primary, "#FFFFFF", 0.12)
    : accent["--color-accent-strong"];
  const panelAccentStrong = panelDark
    ? mixHex(primary, "#FFFFFF", 0.32)
    : accent["--color-accent-strong"];

  const panelVars: Record<string, string> = {
    "--creative-panel-bg": panelBg,
    "--creative-panel-surface": panelSurface,
    "--creative-panel-text": panelText,
    "--creative-panel-text-strong": panelStrong,
    "--creative-panel-muted": panelMuted,
    "--creative-panel-border": panelBorder,
    "--creative-panel-track": panelTrack,
    "--creative-panel-accent": panelAccent,
    "--creative-panel-accent-strong": panelAccentStrong,
    "--creative-dock-bg": panelBg,
    "--creative-dock-surface": panelSurface,
    "--creative-dock-text": panelText,
    "--creative-dock-text-strong": panelStrong,
    "--creative-dock-text-muted": panelMuted,
    "--creative-dock-border": panelBorder,
    "--creative-dock-track": panelTrack,
    "--creative-dock-accent": panelAccent,
    "--creative-dock-accent-strong": panelAccentStrong,
  };
  Object.assign(cssVars, panelVars);

  return {
    primary,
    secondary,
    source,
    preset,
    darkCanvas: effectiveDark,
    cssVars,
  };
}

export interface CreativeDocumentLike {
  documentElement: {
    dataset: Record<string, string | undefined>;
    style: {
      setProperty(name: string, value: string): void;
      removeProperty(name: string): void;
    };
  };
}

/**
 * Apply (or clear) Creative CSS overrides on the document root.
 * When inactive, the Everyday appearance tokens are restored verbatim.
 */
export function applyCreativeToDocument(
  settings: CreativeSettings,
  active: boolean,
  appearance: AppearanceSettings,
  albumPalette?: AlbumPalette | null,
  doc: CreativeDocumentLike | null = typeof document !== "undefined"
    ? (document as unknown as CreativeDocumentLike)
    : null,
): CreativeVisualResolution | null {
  if (!doc) {
    return null;
  }
  const root = doc.documentElement;
  for (const name of CREATIVE_OVERRIDE_VARS) {
    root.style.removeProperty(name);
  }

  if (!active) {
    delete root.dataset.creativePreset;
    delete root.dataset.creativePalette;
    delete root.dataset.creativeSource;
    delete root.dataset.creativeColor;
    applyAppearanceToDocument(
      appearance,
      doc as unknown as Parameters<typeof applyAppearanceToDocument>[1],
    );
    return null;
  }

  const visuals = resolveCreativeVisuals(
    settings,
    appearance.theme,
    albumPalette,
  );
  for (const [name, value] of Object.entries(visuals.cssVars)) {
    root.style.setProperty(name, value);
  }
  root.dataset.creativePreset = settings.preset;
  root.dataset.creativePalette = settings.palette;
  root.dataset.creativeSource = visuals.source;
  root.dataset.creativeColor = visuals.primary;
  return visuals;
}

export function creativeSettingsEqual(
  a: CreativeSettings,
  b: CreativeSettings,
): boolean {
  return (
    a.mode === b.mode &&
    a.lastEverydayView === b.lastEverydayView &&
    a.preset === b.preset &&
    a.palette === b.palette &&
    a.manualColor === b.manualColor &&
    a.pinnedColor === b.pinnedColor &&
    a.atmosphere === b.atmosphere &&
    a.wordGlow === b.wordGlow &&
    a.reduceMotion === b.reduceMotion &&
    a.scenePin === b.scenePin &&
    a.workspaceCollapsed === b.workspaceCollapsed &&
    a.kineticEngine === b.kineticEngine
  );
}
